/**
 * VaultNamespaceBuilder
 *
 * Writes namespace trees inside the shared bare repository: revision bodies
 * as blobs (writeRevisionBlobs), file writes and deletes in one commit per
 * namespace (applyNamespaceChanges), and the wipe of a rebuild (wipeVault).
 *
 * Writes are idempotent: the same changes converge to the same tree, as git
 * objects are content-addressed.
 */

import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';

import { RevisionModel } from '../models/revision.js';
import { VaultNamespaceStateModel } from '../models/vault-namespace-state.js';
import { VaultPagePlacementModel } from '../models/vault-page-placement.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import { VaultUserViewModel } from '../models/vault-user-view.js';
import type { FileChange } from './placement/types.js';
import { withNamespaceLock } from './vault-namespace-lock.js';
import type { TreeEntry } from './vault-repo-storage.js';
import * as VaultRepoStorage from './vault-repo-storage.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Bot identity used for commit author / committer metadata. */
const VAULT_BOT = {
  name: 'GROWI Vault Bot',
  email: 'vault-bot@growi.internal',
} as const;

/** Maximum number of blob writes in flight in writeRevisionBlobs. */
const BLOB_WRITE_CONCURRENCY = 16;

/** Ref path pattern for a namespace HEAD commit. */
function nsRef(namespace: string): string {
  return `refs/namespaces/${namespace}/refs/heads/main`;
}

// ---------------------------------------------------------------------------
// Tree helpers
// ---------------------------------------------------------------------------

/**
 * Reads the root tree entries from the namespace HEAD commit.
 * Returns an empty array when the namespace has no commits yet.
 *
 * @param namespace - Namespace identifier string.
 */
async function readRootTree(
  namespace: string,
): Promise<ReadonlyArray<TreeEntry>> {
  const oid = await VaultRepoStorage.readRef(nsRef(namespace));
  if (oid == null) {
    return [];
  }
  // readTree accepts a commit OID and peels it to its root tree automatically.
  return VaultRepoStorage.readTree(oid);
}

/**
 * A directory being rebuilt: its entries, the subdirectories opened below it,
 * and whether anything at or below it changed.
 */
interface DirectoryUpdate {
  readonly entries: Map<string, TreeEntry>;
  readonly openedDirs: Map<string, DirectoryUpdate>;
  changed: boolean;
}

function directoryUpdate(entries: ReadonlyArray<TreeEntry>): DirectoryUpdate {
  return {
    entries: new Map(entries.map((e) => [e.path, e])),
    openedDirs: new Map(),
    changed: false,
  };
}

/**
 * Starts rebuilding the directory `entry` names; a file of the same name
 * gives way to a new, empty directory.
 */
async function openDirectory(
  entry: TreeEntry | undefined,
): Promise<DirectoryUpdate> {
  return directoryUpdate(
    entry?.type === 'tree' ? await VaultRepoStorage.readTree(entry.oid) : [],
  );
}

/**
 * Writes the changed subdirectories bottom-up, then the directory itself, one
 * tree at a time: each write holds compression buffers outside the V8 heap
 * (research.md, Decision Y). A directory left empty is dropped from its parent.
 *
 * @returns OID of the directory's tree, or null when it ends up empty.
 */
async function writeDirectoryUpdate(
  dir: DirectoryUpdate,
): Promise<string | null> {
  for (const [name, child] of dir.openedDirs) {
    if (!child.changed) {
      continue;
    }
    // biome-ignore lint/performance/noAwaitInLoops: one tree write at a time bounds off-heap memory
    const oid = await writeDirectoryUpdate(child);
    if (oid == null) {
      dir.entries.delete(name);
    } else {
      dir.entries.set(name, { mode: '040000', path: name, oid, type: 'tree' });
    }
  }
  if (dir.entries.size === 0) {
    return null;
  }
  return VaultRepoStorage.writeTree([...dir.entries.values()]);
}

/** Writes the rebuilt root tree; an emptied root is written as the empty tree. */
async function writeRootUpdate(root: DirectoryUpdate): Promise<string> {
  return (await writeDirectoryUpdate(root)) ?? VaultRepoStorage.writeTree([]);
}

// ---------------------------------------------------------------------------
// Namespace changes (write / delete files in one commit)
// ---------------------------------------------------------------------------

/**
 * A namespace change that a git tree cannot hold: a file and a directory of
 * the same name, or two changes to one path. Nothing was written.
 */
export class NamespaceChangeConflictError extends Error {
  constructor(
    readonly namespace: string,
    /** The path of the change that could not be applied. */
    readonly filePath: string,
    /** The path that blocks it: a file where a directory is needed, a non-empty directory, or the same path. */
    readonly blockingPath: string,
  ) {
    super(
      `cannot apply ${filePath} in namespace ${namespace}: ${blockingPath} is in the way`,
    );
    this.name = 'NamespaceChangeConflictError';
  }
}

/** True when the directory, as rebuilt so far, holds no file at any depth. */
function isEmptyDirectory(dir: DirectoryUpdate): boolean {
  const names = new Set([...dir.entries.keys(), ...dir.openedDirs.keys()]);
  return [...names].every((name) => {
    const opened = dir.openedDirs.get(name);
    return opened != null && isEmptyDirectory(opened);
  });
}

/** The directories from the root down to a file's parent, or why there are none. */
type ParentLookup =
  | { readonly kind: 'found'; readonly chain: readonly DirectoryUpdate[] }
  /** A file stands where the directory at `depth` is needed. */
  | { readonly kind: 'file'; readonly depth: number };

/**
 * Walks from the root down through `dirNames`, opening each level once. A
 * missing level opens empty; it is written only if a file is added to it.
 */
async function lookUpParent(
  root: DirectoryUpdate,
  dirNames: readonly string[],
): Promise<ParentLookup> {
  const chain = [root];
  let dir = root;
  for (const [depth, name] of dirNames.entries()) {
    let child = dir.openedDirs.get(name);
    if (child == null) {
      const entry = dir.entries.get(name);
      if (entry?.type === 'blob') {
        return { kind: 'file', depth };
      }
      // biome-ignore lint/performance/noAwaitInLoops: each level must be read before descending into it
      child = await openDirectory(entry);
      dir.openedDirs.set(name, child);
    }
    dir = child;
    chain.push(dir);
  }
  return { kind: 'found', chain };
}

function markChanged(chain: readonly DirectoryUpdate[]): void {
  for (const dir of chain) {
    dir.changed = true;
  }
}

async function deleteFile(
  root: DirectoryUpdate,
  segments: readonly string[],
): Promise<void> {
  const parent = await lookUpParent(root, segments.slice(0, -1));
  if (parent.kind === 'file') {
    return; // the file is already absent
  }
  const dir = parent.chain[parent.chain.length - 1];
  const fileName = segments[segments.length - 1];
  // Only a file is removed; a directory of that name holds other paths.
  if (dir.entries.get(fileName)?.type === 'blob') {
    dir.entries.delete(fileName);
    markChanged(parent.chain);
  }
}

async function writeFile(
  namespace: string,
  root: DirectoryUpdate,
  segments: readonly string[],
  blobOid: string,
): Promise<void> {
  const filePath = segments.join('/');
  const parent = await lookUpParent(root, segments.slice(0, -1));
  if (parent.kind === 'file') {
    throw new NamespaceChangeConflictError(
      namespace,
      filePath,
      segments.slice(0, parent.depth + 1).join('/'),
    );
  }
  const dir = parent.chain[parent.chain.length - 1];
  const fileName = segments[segments.length - 1];

  const openedDir = dir.openedDirs.get(fileName);
  const existing = dir.entries.get(fileName);
  const blockedByDirectory =
    openedDir != null
      ? !isEmptyDirectory(openedDir)
      : existing?.type === 'tree';
  if (blockedByDirectory) {
    throw new NamespaceChangeConflictError(namespace, filePath, filePath);
  }
  if (
    openedDir == null &&
    existing?.type === 'blob' &&
    existing.oid === blobOid
  ) {
    return; // already in place
  }
  // A directory emptied by this call's deletes gives way to the file.
  dir.openedDirs.delete(fileName);
  dir.entries.set(fileName, {
    mode: '100644',
    path: fileName,
    oid: blobOid,
    type: 'blob',
  });
  markChanged(parent.chain);
}

/**
 * Applies the changes to a namespace tree in memory: deletes first, then
 * writes, so the order of `changes` does not matter. Throws
 * NamespaceChangeConflictError before anything is written when a write cannot
 * be placed, as `git update-index --add` without `--replace` refuses it.
 */
async function applyChangesToTree(
  namespace: string,
  rootEntries: ReadonlyArray<TreeEntry>,
  changes: readonly FileChange[],
): Promise<DirectoryUpdate> {
  const seen = new Set<string>();
  for (const { filePath } of changes) {
    if (seen.has(filePath)) {
      throw new NamespaceChangeConflictError(namespace, filePath, filePath);
    }
    seen.add(filePath);
  }

  const root = directoryUpdate(rootEntries);
  for (const change of changes) {
    if (change.kind === 'delete') {
      // biome-ignore lint/performance/noAwaitInLoops: changes share directories, so they are applied in turn
      await deleteFile(root, change.filePath.split('/'));
    }
  }
  for (const change of changes) {
    if (change.kind === 'write') {
      // biome-ignore lint/performance/noAwaitInLoops: changes share directories, so they are applied in turn
      await writeFile(
        namespace,
        root,
        change.filePath.split('/'),
        change.blobOid,
      );
    }
  }
  return root;
}

// ---------------------------------------------------------------------------
// Commit + ref update helpers
// ---------------------------------------------------------------------------

/**
 * The namespace ref has moved to the new commit, but vault_namespace_state
 * was not updated; retry with `completeRecording`, not by re-applying (see
 * research.md).
 */
export class NamespaceStateNotRecordedError extends Error {
  /** The namespaces whose ref moved without their state being recorded. */
  readonly namespaces: readonly string[];

  /**
   * Records the commit each namespace ref points to when called. Must not be
   * called while holding these namespaces' lock: the lock is not reentrant.
   */
  readonly completeRecording: () => Promise<void>;

  constructor(namespaces: string | readonly string[], cause: unknown) {
    const list = typeof namespaces === 'string' ? [namespaces] : namespaces;
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `vault_namespace_state for ${list.join(', ')} was not recorded after its ref moved: ${reason}`,
      { cause },
    );
    this.name = 'NamespaceStateNotRecordedError';
    this.namespaces = list;
    this.completeRecording = () =>
      withNamespaceLock(list, async () => {
        for (const namespace of list) {
          // biome-ignore lint/performance/noAwaitInLoops: one state write per namespace, as each commit made one
          await recordCurrentRef(namespace);
        }
      });
  }
}

/**
 * Writes vault_namespace_state from the ref as it is now, not from the
 * applied commit: a squash may have rewritten the ref since (see design.md,
 * VaultNamespaceBuilder, "ref が進んだあとの失敗").
 */
async function recordCurrentRef(namespace: string): Promise<void> {
  const commitOid = await VaultRepoStorage.readRef(nsRef(namespace));
  if (commitOid == null) {
    // No writer deletes a ref between an apply and its continuation.
    throw new Error(
      `namespace ${namespace} has no ref to record after its instruction was applied`,
    );
  }
  await VaultNamespaceStateModel.upsertNamespace(namespace, commitOid);
}

/**
 * Creates a commit on top of the current namespace HEAD and updates the ref.
 *
 * @param namespace  - Namespace string used to resolve the ref path.
 * @param treeOid    - Root tree OID for the new commit.
 * @param message    - Commit message.
 * @returns New commit OID.
 */
async function commitAndUpdateRef(
  namespace: string,
  treeOid: string,
  message: string,
): Promise<string> {
  const parentOid = await VaultRepoStorage.readRef(nsRef(namespace));
  const parents = parentOid != null ? [parentOid] : [];
  const timestamp = Math.floor(Date.now() / 1000);

  const commitOid = await VaultRepoStorage.writeCommit({
    tree: treeOid,
    parents,
    message,
    author: { ...VAULT_BOT, timestamp },
    committer: { ...VAULT_BOT, timestamp },
  });

  await VaultRepoStorage.updateRef(nsRef(namespace), commitOid);
  try {
    await VaultNamespaceStateModel.upsertNamespace(namespace, commitOid);
  } catch (err) {
    throw new NamespaceStateNotRecordedError(namespace, err);
  }

  return commitOid;
}

/** Every namespace that has a vault_namespace_state document. */
async function recordedNamespaces(): Promise<string[]> {
  const docs = await VaultNamespaceStateModel.find({}, { namespace: 1 }).lean<
    { namespace: string }[]
  >();
  return docs.map((doc) => doc.namespace);
}

/**
 * Deletes every namespace ref on disk, including view refs and refs
 * vault_namespace_state has no record of, and clears what records them:
 * vault_namespace_state, vault_user_views and vault_page_placements. The
 * object pool is preserved; reconcile run records are kept.
 */
async function clearVaultContent(): Promise<void> {
  await VaultRepoStorage.deleteAllNamespaceRefs();
  await VaultNamespaceStateModel.deleteAll();
  await VaultUserViewModel.deleteAll();
  await VaultPagePlacementModel.deleteAll();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Writes the body of each revision found as a blob while the revisions are
 * still being read, so only the bodies being written are held in memory
 * (see research.md, Decision Z).
 *
 * @returns revisionId → blob OID, for the revisions that were found.
 */
export async function writeRevisionBlobs(
  revisionIds: ReadonlyArray<string>,
): Promise<Map<string, string>> {
  const blobOids = new Map<string, string>();
  const inFlight = new Set<Promise<void>>();
  let failure: { readonly error: unknown } | undefined;

  const { query } = RevisionModel.bodyQueryByIds(revisionIds);
  try {
    for await (const doc of query.cursor()) {
      // A write never rejects: its failure is kept and rethrown below, so a
      // write still in flight cannot reject with nobody listening.
      const write = (async () => {
        try {
          // A document without a body field is written as an empty file.
          const blobOid = await VaultRepoStorage.writeBlob(
            Buffer.from(doc.body ?? ''),
          );
          blobOids.set(String(doc._id), blobOid);
        } catch (error) {
          failure ??= { error };
        }
      })();
      inFlight.add(write);
      write.finally(() => inFlight.delete(write));
      if (inFlight.size >= BLOB_WRITE_CONCURRENCY) {
        await Promise.race(inFlight);
      }
      if (failure != null) {
        break; // leaving the loop closes the cursor
      }
    }
  } finally {
    await Promise.all(inFlight);
  }
  if (failure != null) {
    throw failure.error;
  }
  return blobOids;
}

/**
 * Applies file changes to one namespace in a single commit, writing each
 * changed directory once; makes no commit when the tree would not change.
 * After it returns, every write is at its path and every delete is absent;
 * a directory emptied by the deletes is removed.
 *
 * The caller holds withNamespaceLock for `namespace`; this never takes it
 * (the lock is not reentrant), so call NamespaceStateNotRecordedError's
 * `completeRecording` only after releasing it.
 *
 * @throws NamespaceChangeConflictError, with nothing written, when a write
 *   meets a file where it needs a directory or a non-empty directory where
 *   its file goes, or when two changes name the same path.
 */
export async function applyNamespaceChanges(
  namespace: string,
  changes: readonly FileChange[],
  message: string,
): Promise<void> {
  const root = await applyChangesToTree(
    namespace,
    await readRootTree(namespace),
    changes,
  );
  if (!root.changed) {
    return;
  }
  await commitAndUpdateRef(namespace, await writeRootUpdate(root), message);
}

/**
 * Wipes the Vault for a rebuild: deletes every namespace ref and view, forgets
 * every placement, and records the current content format version. Takes the
 * lock of every recorded namespace itself, so the caller must hold none.
 */
export async function wipeVault(): Promise<void> {
  await withNamespaceLock(await recordedNamespaces(), async () => {
    await clearVaultContent();
    // Last but one: packed-refs is what keeps refs unreadable, so a wipe that
    // fails halfway must leave it in place (see design.md,
    // VaultMaintenanceScheduler); the version, which claims a finished wipe, last.
    await VaultRepoStorage.dropPackedNamespaceRefs();
    await VaultSyncStateModel.setContentFormatVersion(
      VAULT_PLACEMENT_FORMAT_VERSION,
    );
  });
}
