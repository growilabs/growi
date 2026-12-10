/**
 * VaultNamespaceBuilder
 *
 * Executes a single VaultInstructionDoc and updates the corresponding
 * namespace ref(s) inside the shared bare repository.
 *
 * Supported ops:
 *  - upsert            — add or update a single page blob in a namespace tree
 *  - remove            — delete a single page blob from a namespace tree
 *  - bulk-upsert       — add or update N page blobs in one commit (concurrency 16)
 *  - rename-prefix     — move a subtree within the same namespace (no blob re-write)
 *  - reset-all         — delete all namespace refs and clear state; keep object pool
 *
 * Also exports applyNamespaceChanges (write and delete files in one commit)
 * and wipeVault (the wipe of a rebuild).
 *
 * All ops are idempotent: submitting the same instruction twice produces the
 * same resulting commit OID (content-addressed git objects + deterministic
 * file paths guarantee convergence).
 */

import type { VaultInstructionDoc } from '@growi/core/dist/interfaces/vault';
import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import { loggerFactory } from '@growi/logger';

import { RevisionModel } from '../models/revision.js';
import { VaultInstructionModel } from '../models/vault-instruction.js';
import { VaultNamespaceStateModel } from '../models/vault-namespace-state.js';
import { VaultPagePlacementModel } from '../models/vault-page-placement.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import { VaultUserViewModel } from '../models/vault-user-view.js';
import type { FileChange } from './placement/types.js';
import * as VaultBlobHasher from './vault-blob-hasher.js';
import { withNamespaceLock } from './vault-namespace-lock.js';
import * as VaultPathMapper from './vault-path-mapper.js';
import type { TreeEntry } from './vault-repo-storage.js';
import * as VaultRepoStorage from './vault-repo-storage.js';

const logger = loggerFactory('growi:vault-manager:vault-namespace-builder');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Bot identity used for commit author / committer metadata. */
const VAULT_BOT = {
  name: 'GROWI Vault Bot',
  email: 'vault-bot@growi.internal',
} as const;

/** Maximum number of parallel blob-hash + blob-write tasks in bulk-upsert. */
const BULK_CONCURRENCY = 16;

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
 * Recursively inserts or replaces `blobOid` at `segments` depth inside the
 * provided tree entries, rebuilding and writing parent trees bottom-up.
 *
 * @param entries   - Current tree entries at this directory level.
 * @param segments  - Remaining path components below this level.
 * @param blobOid   - 40-char SHA-1 of the blob to store.
 * @returns New root-level tree OID after all subtrees have been written.
 */
async function upsertEntryInTree(
  entries: ReadonlyArray<TreeEntry>,
  segments: string[],
  blobOid: string,
): Promise<string> {
  const [head, ...rest] = segments;

  if (rest.length === 0) {
    // Leaf level: replace or insert a blob entry.
    const updated: TreeEntry[] = entries
      .filter((e) => e.path !== head)
      .concat([{ mode: '100644', path: head, oid: blobOid, type: 'blob' }]);
    return VaultRepoStorage.writeTree(updated);
  }

  // Directory level: find or create the subtree entry, recurse into it.
  const existing = entries.find((e) => e.path === head && e.type === 'tree');
  const childEntries: ReadonlyArray<TreeEntry> =
    existing != null ? await VaultRepoStorage.readTree(existing.oid) : [];

  const childTreeOid = await upsertEntryInTree(childEntries, rest, blobOid);

  const updated: TreeEntry[] = entries
    .filter((e) => e.path !== head)
    .concat([{ mode: '040000', path: head, oid: childTreeOid, type: 'tree' }]);
  return VaultRepoStorage.writeTree(updated);
}

/**
 * Recursively removes the entry at `segments` depth from the tree.
 * Empty intermediate directories are pruned from their parent trees.
 *
 * @param entries  - Current tree entries at this directory level.
 * @param segments - Remaining path components below this level.
 * @returns New root-level tree OID, or null when the resulting tree is empty.
 */
async function removeEntryFromTree(
  entries: ReadonlyArray<TreeEntry>,
  segments: string[],
): Promise<string | null> {
  const [head, ...rest] = segments;

  if (rest.length === 0) {
    // Leaf level: drop the blob entry.
    const updated = entries.filter((e) => e.path !== head);
    if (updated.length === 0) {
      return null; // signal empty — parent will prune this directory
    }
    return VaultRepoStorage.writeTree(updated);
  }

  // Directory level: recurse.
  const existing = entries.find((e) => e.path === head && e.type === 'tree');
  if (existing == null) {
    // Path not found — tree is already in the desired state.
    return VaultRepoStorage.writeTree([...entries]);
  }

  const childEntries = await VaultRepoStorage.readTree(existing.oid);
  const childTreeOid = await removeEntryFromTree(childEntries, rest);

  let updated: TreeEntry[];
  if (childTreeOid == null) {
    // Child tree is now empty — prune it.
    updated = entries.filter((e) => e.path !== head);
  } else {
    updated = entries
      .filter((e) => e.path !== head)
      .concat([
        { mode: '040000', path: head, oid: childTreeOid, type: 'tree' },
      ]);
  }

  if (updated.length === 0) {
    return null;
  }
  return VaultRepoStorage.writeTree(updated);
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
 * Starts rebuilding the directory `entry` names. Like upsertEntryInTree, a
 * file of the same name gives way to a new, empty directory.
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

/**
 * Upserts a batch of (filePath, blobOid) pairs and returns the new root tree.
 * Each changed directory is read and written once, whatever the number of
 * files in it; the result equals upserting the files one by one, in order
 * (see research.md, Decision Y).
 *
 * @param rootEntries - Starting root tree entries (may be empty for a new namespace).
 * @param patches     - List of (filePath, blobOid) to upsert.
 * @returns OID of the resulting root tree.
 */
async function applyPatchesToTree(
  rootEntries: ReadonlyArray<TreeEntry>,
  patches: ReadonlyArray<{ filePath: string; blobOid: string }>,
): Promise<string> {
  const root = directoryUpdate(rootEntries);

  for (const { filePath, blobOid } of patches) {
    const segments = filePath.split('/');
    const fileName = segments[segments.length - 1];
    let dir = root;
    dir.changed = true;
    for (const name of segments.slice(0, -1)) {
      let child = dir.openedDirs.get(name);
      if (child == null) {
        // biome-ignore lint/performance/noAwaitInLoops: each level must be read before descending into it
        child = await openDirectory(dir.entries.get(name));
        dir.openedDirs.set(name, child);
      }
      dir = child;
      dir.changed = true;
    }
    // A later file replaces a directory of the same name, as a later upsert would.
    dir.openedDirs.delete(fileName);
    dir.entries.set(fileName, {
      mode: '100644',
      path: fileName,
      oid: blobOid,
      type: 'blob',
    });
  }

  return writeRootUpdate(root);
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
// Subtree extraction / mounting helpers (rename-prefix)
// ---------------------------------------------------------------------------

/**
 * Reads the subtree OID at the given directory prefix within the root tree.
 * Returns null when the prefix does not exist.
 *
 * @param rootEntries - Root-level tree entries.
 * @param segments    - Directory segments of the prefix path.
 */
async function getSubtreeOid(
  rootEntries: ReadonlyArray<TreeEntry>,
  segments: string[],
): Promise<string | null> {
  let entries = rootEntries;
  for (const seg of segments) {
    const found = entries.find((e) => e.path === seg && e.type === 'tree');
    if (found == null) {
      return null;
    }
    // biome-ignore lint/performance/noAwaitInLoops: each level of the tree path must be read before descending
    entries = await VaultRepoStorage.readTree(found.oid);
  }
  // The subtree OID of the innermost directory — write the current entries
  // so we have a stable OID reference.
  return VaultRepoStorage.writeTree([...entries]);
}

/**
 * Inserts a subtree OID at `segments` depth inside the provided tree,
 * writing all ancestor trees bottom-up.
 *
 * @param entries    - Current tree entries at this level.
 * @param segments   - Directory path components.
 * @param subtreeOid - OID of the subtree to mount.
 * @returns OID of the updated tree at this level.
 */
async function mountSubtreeInTree(
  entries: ReadonlyArray<TreeEntry>,
  segments: string[],
  subtreeOid: string,
): Promise<string> {
  const [head, ...rest] = segments;

  if (rest.length === 0) {
    // Mount the subtree directly here.
    const updated: TreeEntry[] = entries
      .filter((e) => e.path !== head)
      .concat([{ mode: '040000', path: head, oid: subtreeOid, type: 'tree' }]);
    return VaultRepoStorage.writeTree(updated);
  }

  // Recurse into the existing child, or start with empty entries.
  const existing = entries.find((e) => e.path === head && e.type === 'tree');
  const childEntries: ReadonlyArray<TreeEntry> =
    existing != null ? await VaultRepoStorage.readTree(existing.oid) : [];

  const childTreeOid = await mountSubtreeInTree(childEntries, rest, subtreeOid);

  const updated: TreeEntry[] = entries
    .filter((e) => e.path !== head)
    .concat([{ mode: '040000', path: head, oid: childTreeOid, type: 'tree' }]);
  return VaultRepoStorage.writeTree(updated);
}

/**
 * Merges the `moved` tree into the `destination` tree recursively and returns
 * the OID of the merged tree.
 */
async function mergeTrees(
  destinationOid: string,
  movedOid: string,
): Promise<string> {
  const [destination, moved] = await Promise.all([
    VaultRepoStorage.readTree(destinationOid),
    VaultRepoStorage.readTree(movedOid),
  ]);

  const movedByName = new Map(moved.map((entry) => [entry.path, entry]));
  const destinationNames = new Set(destination.map((entry) => entry.path));

  const mergedSameNames = await Promise.all(
    destination.map(async (entry): Promise<TreeEntry> => {
      const counterpart = movedByName.get(entry.path);
      if (
        counterpart != null &&
        entry.type === 'tree' &&
        counterpart.type === 'tree'
      ) {
        return { ...entry, oid: await mergeTrees(entry.oid, counterpart.oid) };
      }
      // Any other name conflict means two pages map to one file and only one
      // can stay; the entry already there is kept so existing content is never
      // deleted (see research.md, Decision I).
      return entry;
    }),
  );
  const movedOnly = moved.filter((entry) => !destinationNames.has(entry.path));

  return VaultRepoStorage.writeTree([...mergedSameNames, ...movedOnly]);
}

/**
 * Returns the OID of the blob at `segments` depth, or null when absent.
 */
async function findBlobOid(
  rootEntries: ReadonlyArray<TreeEntry>,
  segments: string[],
): Promise<string | null> {
  const [head, ...rest] = segments;
  if (rest.length === 0) {
    return (
      rootEntries.find((e) => e.path === head && e.type === 'blob')?.oid ?? null
    );
  }
  const dir = rootEntries.find((e) => e.path === head && e.type === 'tree');
  if (dir == null) return null;
  return findBlobOid(await VaultRepoStorage.readTree(dir.oid), rest);
}

/**
 * Removes the subtree at `segments` depth from the root tree.
 * Returns null when the result is an empty tree.
 */
async function removeSubtreeFromTree(
  entries: ReadonlyArray<TreeEntry>,
  segments: string[],
): Promise<string | null> {
  const [head, ...rest] = segments;

  if (rest.length === 0) {
    const updated = entries.filter((e) => e.path !== head);
    if (updated.length === 0) return null;
    return VaultRepoStorage.writeTree(updated);
  }

  const existing = entries.find((e) => e.path === head && e.type === 'tree');
  if (existing == null) {
    // Already absent — idempotent
    return VaultRepoStorage.writeTree([...entries]);
  }

  const childEntries = await VaultRepoStorage.readTree(existing.oid);
  const childOid = await removeSubtreeFromTree(childEntries, rest);

  let updated: TreeEntry[];
  if (childOid == null) {
    updated = entries.filter((e) => e.path !== head);
  } else {
    updated = entries
      .filter((e) => e.path !== head)
      .concat([{ mode: '040000', path: head, oid: childOid, type: 'tree' }]);
  }

  if (updated.length === 0) return null;
  return VaultRepoStorage.writeTree(updated);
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

// ---------------------------------------------------------------------------
// Op implementations
// ---------------------------------------------------------------------------

/**
 * Handles op === 'upsert': write a single page blob and update the namespace tree.
 */
async function applyUpsert(instruction: VaultInstructionDoc): Promise<void> {
  const { namespace, pageId, pagePath, revisionId } = instruction.payload;

  if (
    namespace == null ||
    pageId == null ||
    pagePath == null ||
    revisionId == null
  ) {
    throw new Error(
      `upsert instruction ${instruction._id} is missing required payload fields`,
    );
  }

  const filePath = VaultPathMapper.map(pagePath);

  const revision = await RevisionModel.findBodyById(revisionId);
  if (revision == null) {
    throw new Error(
      `Revision ${revisionId} not found for upsert instruction ${instruction._id}`,
    );
  }

  const bodyBuffer = Buffer.from(revision.body);
  const blobOid = await VaultBlobHasher.hashBlob(bodyBuffer);
  await VaultRepoStorage.writeBlob(bodyBuffer);

  const rootEntries = await readRootTree(namespace);
  const newTreeOid = await upsertEntryInTree(
    rootEntries,
    filePath.split('/'),
    blobOid,
  );

  const message =
    `vault: ${namespace} upsert ${pagePath}\n\n` +
    `operation: upsert\n` +
    `pageId: ${pageId}\n` +
    `revisionId: ${revisionId}\n` +
    `issuedAt: ${instruction.issuedAt.toISOString()}`;

  await commitAndUpdateRef(namespace, newTreeOid, message);
}

/**
 * Handles op === 'remove': delete a page blob entry from the namespace tree.
 */
async function applyRemove(instruction: VaultInstructionDoc): Promise<void> {
  const { namespace, pageId, pagePath } = instruction.payload;

  if (namespace == null || pageId == null || pagePath == null) {
    throw new Error(
      `remove instruction ${instruction._id} is missing required payload fields`,
    );
  }

  // Skip excluded paths (e.g. /trash/) — no commit, no vault_namespace_state update.
  if (VaultPathMapper.isExcludedFromVault(pagePath)) {
    return;
  }

  const filePath = VaultPathMapper.map(pagePath);
  const rootEntries = await readRootTree(namespace);
  const newTreeOid = await removeEntryFromTree(
    rootEntries,
    filePath.split('/'),
  );

  // If the tree is empty after removal, write an empty tree.
  const finalTreeOid = newTreeOid ?? (await VaultRepoStorage.writeTree([]));

  const message =
    `vault: ${namespace} remove ${pagePath}\n\n` +
    `operation: remove\n` +
    `pageId: ${pageId}\n` +
    `issuedAt: ${instruction.issuedAt.toISOString()}`;

  await commitAndUpdateRef(namespace, finalTreeOid, message);
}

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
      if (inFlight.size >= BULK_CONCURRENCY) {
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
 * Handles op === 'bulk-upsert': write N page blobs in parallel then rebuild
 * the namespace tree in a single commit.
 */
async function applyBulkUpsert(
  instruction: VaultInstructionDoc,
): Promise<void> {
  const { namespace, entries } = instruction.payload;

  if (namespace == null || entries == null || entries.length === 0) {
    throw new Error(
      `bulk-upsert instruction ${instruction._id} is missing required payload fields`,
    );
  }

  // Filter out excluded paths (e.g. /trash/) before processing.
  const filteredEntries = entries.filter(
    (e) => !VaultPathMapper.isExcludedFromVault(e.pagePath),
  );
  if (filteredEntries.length === 0) {
    // Trash-only instruction — no commit, no vault_namespace_state update.
    return;
  }

  const blobOids = await writeRevisionBlobs(
    filteredEntries.map((e) => e.revisionId),
  );

  // Presence in the map decides, not the body: an empty body is a real revision.
  // An id that bodyQueryByIds rejected as invalid can never be in the map.
  // In entry order, not the order revisions arrived in: a later entry wins.
  const writableEntries: typeof filteredEntries = [];
  const patches: { filePath: string; blobOid: string }[] = [];
  const missingRevisionIds: string[] = [];
  for (const entry of filteredEntries) {
    const blobOid = blobOids.get(entry.revisionId);
    if (blobOid == null) {
      missingRevisionIds.push(entry.revisionId);
    } else {
      writableEntries.push(entry);
      patches.push({ filePath: VaultPathMapper.map(entry.pagePath), blobOid });
    }
  }
  if (missingRevisionIds.length > 0) {
    logger.warn(
      {
        instructionId: String(instruction._id),
        missingCount: missingRevisionIds.length,
        missingRevisionIds,
      },
      'bulk-upsert: skipped entries whose revision was not found',
    );
  }
  if (writableEntries.length === 0) {
    // No revision found — no commit, no vault_namespace_state update.
    return;
  }

  // Rebuild the namespace tree once with all patches.
  const rootEntries = await readRootTree(namespace);
  const newTreeOid = await applyPatchesToTree(rootEntries, patches);

  const firstEntry = writableEntries[0];
  const lastEntry = writableEntries[writableEntries.length - 1];

  const message =
    `vault: ${namespace} bulk-upsert ${writableEntries.length} entries\n\n` +
    `operation: bulk-upsert\n` +
    `entryCount: ${writableEntries.length}\n` +
    `firstPageId: ${firstEntry.pageId}\n` +
    `lastPageId: ${lastEntry.pageId}\n` +
    `issuedAt: ${instruction.issuedAt.toISOString()}`;

  await commitAndUpdateRef(namespace, newTreeOid, message);
}

/** Reads the entries of a tree OID, treating null (an emptied tree) as empty. */
function readTreeOrEmpty(
  oid: string | null,
): Promise<ReadonlyArray<TreeEntry>> {
  return oid != null ? VaultRepoStorage.readTree(oid) : Promise.resolve([]);
}

/**
 * Handles op === 'rename-prefix': move a subtree within the same namespace,
 * merging it into the destination directory when that already exists.
 * Blobs are not re-written — only tree objects change.
 */
async function applyRenamePrefix(
  instruction: VaultInstructionDoc,
): Promise<void> {
  const { namespace, oldPrefix, newPrefix } = instruction.payload;

  if (namespace == null || oldPrefix == null || newPrefix == null) {
    throw new Error(
      `rename-prefix instruction ${instruction._id} is missing required payload fields`,
    );
  }

  const oldFilePrefix = VaultPathMapper.mapPrefix(oldPrefix);
  const newFilePrefix = VaultPathMapper.mapPrefix(newPrefix);
  const oldSegments = oldFilePrefix.split('/');
  const newSegments = newFilePrefix.split('/');

  let rootEntries = await readRootTree(namespace);

  // When renaming under itself (/a -> /a/b), the renamed page's own file
  // (a/b.md) lies inside the moved directory. GROWI refuses to rename onto an
  // existing page, so that file can only be the renamed page itself: keep it
  // where it is instead of carrying it along to a/b/b.md.
  const ownFileSegments = VaultPathMapper.map(newPrefix).split('/');
  const ownFileOid = newFilePrefix.startsWith(`${oldFilePrefix}/`)
    ? await findBlobOid(rootEntries, ownFileSegments)
    : null;
  if (ownFileOid != null) {
    rootEntries = await readTreeOrEmpty(
      await removeEntryFromTree(rootEntries, ownFileSegments),
    );
  }

  const subtreeOid = await getSubtreeOid(rootEntries, oldSegments);
  const afterRemoveOid = await removeSubtreeFromTree(rootEntries, oldSegments);
  const afterRemoveEntries = await readTreeOrEmpty(afterRemoveOid);

  let newTreeOid: string;
  if (subtreeOid != null) {
    const destinationOid = await getSubtreeOid(afterRemoveEntries, newSegments);
    newTreeOid = await mountSubtreeInTree(
      afterRemoveEntries,
      newSegments,
      destinationOid != null
        ? await mergeTrees(destinationOid, subtreeOid)
        : subtreeOid,
    );
  } else {
    // Source prefix did not exist — tree is already in desired state.
    newTreeOid = afterRemoveOid ?? (await VaultRepoStorage.writeTree([]));
  }

  if (ownFileOid != null) {
    newTreeOid = await upsertEntryInTree(
      await VaultRepoStorage.readTree(newTreeOid),
      ownFileSegments,
      ownFileOid,
    );
  }

  const message =
    `vault: ${namespace} rename-prefix ${oldPrefix}→${newPrefix}\n\n` +
    `operation: rename-prefix\n` +
    `oldPrefix: ${oldPrefix}\n` +
    `newPrefix: ${newPrefix}\n` +
    `issuedAt: ${instruction.issuedAt.toISOString()}`;

  await commitAndUpdateRef(namespace, newTreeOid, message);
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

/**
 * Handles op === 'reset-all': the wipe of wipeVault, under the locks
 * applyInstruction already holds, without recording the content format: the
 * bootstrap that follows it fills no placement list. Instructions still
 * pending from before the wipe are superseded by it: the rebuild that follows
 * re-derives their effect from the database.
 */
async function applyResetAll(instruction: VaultInstructionDoc): Promise<void> {
  await clearVaultContent();
  await VaultInstructionModel.supersedeUnprocessedBefore(instruction.issuedAt);
  // Last: packed-refs is what keeps refs unreadable, so a wipe that fails
  // halfway must leave it in place (see design.md, VaultMaintenanceScheduler).
  await VaultRepoStorage.dropPackedNamespaceRefs();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Applies a single VaultInstructionDoc to the shared bare repository.
 *
 * The function dispatches to the appropriate op handler based on
 * `instruction.op` and resolves when all git objects, refs, and
 * MongoDB state have been updated atomically within each namespace.
 *
 * Idempotency guarantee: submitting the same instruction twice converges
 * to the same commit OID because git object storage is content-addressed
 * and VaultPathMapper is a pure function.
 *
 * @param instruction - The instruction document to process.
 */
export async function applyInstruction(
  instruction: VaultInstructionDoc,
): Promise<void> {
  const namespaces = await namespacesWrittenBy(instruction);
  await withNamespaceLock(namespaces, () => dispatchOp(instruction));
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
    // packed-refs goes only after every other step succeeded (see
    // applyResetAll), and the version, which claims a finished wipe, last.
    await VaultRepoStorage.dropPackedNamespaceRefs();
    await VaultSyncStateModel.setContentFormatVersion(
      VAULT_PLACEMENT_FORMAT_VERSION,
    );
  });
}

/**
 * Returns the namespaces whose ref the instruction may write. reset-all
 * locks every namespace that has a vault_namespace_state document: the only
 * other writer it can overlap with is a squash, which locks by that document.
 */
function namespacesWrittenBy(
  instruction: VaultInstructionDoc,
): Promise<string[]> {
  if (instruction.op === 'reset-all') {
    return recordedNamespaces();
  }
  const { namespace } = instruction.payload;
  return Promise.resolve(namespace != null ? [namespace] : []);
}

async function dispatchOp(instruction: VaultInstructionDoc): Promise<void> {
  switch (instruction.op) {
    case 'upsert':
      await applyUpsert(instruction);
      break;
    case 'remove':
      await applyRemove(instruction);
      break;
    case 'bulk-upsert':
      await applyBulkUpsert(instruction);
      break;
    case 'rename-prefix':
      await applyRenamePrefix(instruction);
      break;
    case 'reset-all':
      await applyResetAll(instruction);
      break;
    default: {
      // TypeScript exhaustiveness check
      const _exhaustive: never = instruction.op;
      throw new Error(`Unknown vault instruction op: ${_exhaustive}`);
    }
  }
}
