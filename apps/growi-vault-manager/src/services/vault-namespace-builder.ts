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
 * All ops are idempotent: submitting the same instruction twice produces the
 * same resulting commit OID (content-addressed git objects + deterministic
 * file paths guarantee convergence).
 */

import type { VaultInstructionDoc } from '@growi/core/dist/interfaces/vault';
import { loggerFactory } from '@growi/logger';

import { RevisionModel } from '../models/revision.js';
import { VaultInstructionModel } from '../models/vault-instruction.js';
import { VaultNamespaceStateModel } from '../models/vault-namespace-state.js';
import { VaultUserViewModel } from '../models/vault-user-view.js';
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

/** A directory being rebuilt: its entries, and the subdirectories that change. */
interface DirectoryUpdate {
  readonly entries: Map<string, TreeEntry>;
  readonly changedDirs: Map<string, DirectoryUpdate>;
}

function directoryUpdate(entries: ReadonlyArray<TreeEntry>): DirectoryUpdate {
  return {
    entries: new Map(entries.map((e) => [e.path, e])),
    changedDirs: new Map(),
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

/** Writes the changed subdirectories bottom-up, then the directory itself. */
async function writeDirectoryUpdate(dir: DirectoryUpdate): Promise<string> {
  const childOids = await Promise.all(
    [...dir.changedDirs].map(
      async ([name, child]) =>
        [name, await writeDirectoryUpdate(child)] as const,
    ),
  );
  for (const [name, oid] of childOids) {
    dir.entries.set(name, { mode: '040000', path: name, oid, type: 'tree' });
  }
  return VaultRepoStorage.writeTree([...dir.entries.values()]);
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
    for (const name of segments.slice(0, -1)) {
      let child = dir.changedDirs.get(name);
      if (child == null) {
        // biome-ignore lint/performance/noAwaitInLoops: each level must be read before descending into it
        child = await openDirectory(dir.entries.get(name));
        dir.changedDirs.set(name, child);
      }
      dir = child;
    }
    // A later file replaces a directory of the same name, as a later upsert would.
    dir.changedDirs.delete(fileName);
    dir.entries.set(fileName, {
      mode: '100644',
      path: fileName,
      oid: blobOid,
      type: 'blob',
    });
  }

  return writeDirectoryUpdate(root);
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
  /**
   * Records the commit the namespace ref points to when called. Must not be
   * called while holding this namespace's lock: the lock is not reentrant.
   */
  readonly completeRecording: () => Promise<void>;

  constructor(namespace: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `vault_namespace_state for ${namespace} was not recorded after its ref moved: ${reason}`,
      { cause },
    );
    this.name = 'NamespaceStateNotRecordedError';
    this.completeRecording = () =>
      withNamespaceLock([namespace], () => recordCurrentRef(namespace));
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
// Simple concurrency limiter (avoids external dependencies)
// ---------------------------------------------------------------------------

/**
 * Runs `tasks` with at most `concurrency` promises in-flight at a time.
 * Returns results in the same order as the input array.
 *
 * @param tasks       - Array of async factory functions.
 * @param concurrency - Maximum parallel in-flight tasks.
 */
async function withConcurrency<T>(
  tasks: ReadonlyArray<() => Promise<T>>,
  concurrency: number,
): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let index = 0;

  async function worker(): Promise<void> {
    while (true) {
      const i = index++;
      if (i >= tasks.length) break;
      // biome-ignore lint/performance/noAwaitInLoops: worker intentionally processes tasks sequentially within its own concurrency slot
      results[i] = await tasks[i]();
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, tasks.length) },
    () => worker(),
  );
  await Promise.all(workers);
  return results;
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

  // Fetch all revision bodies in one query using cursor streaming.
  const revisionIds = filteredEntries.map((e) => e.revisionId);
  const revisionMap = new Map<string, string>(); // revisionId → body

  const { query } = RevisionModel.bodyQueryByIds(revisionIds);
  const cursor = query.cursor();
  for await (const rawDoc of cursor) {
    // Mongoose document cursor yields typed documents; cast for safe field access.
    const doc = rawDoc as { _id: unknown; body: string };
    revisionMap.set(String(doc._id), doc.body);
  }

  // Presence in the map decides, not the body: an empty body is a real revision.
  // An id that bodyQueryByIds rejected as invalid can never be in the map.
  const writableEntries = filteredEntries.filter((e) =>
    revisionMap.has(e.revisionId),
  );
  const missingRevisionIds = filteredEntries
    .filter((e) => !revisionMap.has(e.revisionId))
    .map((e) => e.revisionId);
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

  // Compute (filePath, blobOid) in parallel with concurrency 16.
  const tasks: Array<() => Promise<{ filePath: string; blobOid: string }>> =
    writableEntries.map((entry) => async () => {
      const filePath = VaultPathMapper.map(entry.pagePath);
      const body = revisionMap.get(entry.revisionId) ?? '';
      const bodyBuffer = Buffer.from(body);
      const blobOid = await VaultBlobHasher.hashBlob(bodyBuffer);
      await VaultRepoStorage.writeBlob(bodyBuffer);
      return { filePath, blobOid };
    });

  const patches = await withConcurrency(tasks, BULK_CONCURRENCY);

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

/**
 * Handles op === 'reset-all': delete every namespace ref on disk, including
 * view refs and refs vault_namespace_state has no record of, and clear
 * vault_namespace_state + vault_user_views.  The object pool is preserved.
 * Instructions still pending from before the wipe are superseded by it: the
 * rebuild that follows re-derives their effect from the database.
 */
async function applyResetAll(instruction: VaultInstructionDoc): Promise<void> {
  await VaultRepoStorage.deleteAllNamespaceRefs();

  // Clear MongoDB state collections.
  await VaultNamespaceStateModel.deleteAll();
  await VaultUserViewModel.deleteAll();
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
 * Returns the namespaces whose ref the instruction may write. reset-all
 * locks every namespace that has a vault_namespace_state document: the only
 * other writer it can overlap with is a squash, which locks by that document.
 */
async function namespacesWrittenBy(
  instruction: VaultInstructionDoc,
): Promise<string[]> {
  if (instruction.op === 'reset-all') {
    const docs = await VaultNamespaceStateModel.find({}, { namespace: 1 }).lean<
      { namespace: string }[]
    >();
    return docs.map((doc) => doc.namespace);
  }
  const { namespace } = instruction.payload;
  return namespace != null ? [namespace] : [];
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
