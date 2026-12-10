import { execFileSync } from 'node:child_process';
import mongoose from 'mongoose';
import { expect } from 'vitest';

import { VaultPagePlacementModel } from '../../models/vault-page-placement.js';
import { applyNamespaceChanges } from '../../services/vault-namespace-builder.js';
import { withNamespaceLock } from '../../services/vault-namespace-lock.js';
import {
  getRepoPath,
  readRef,
  writeBlob,
} from '../../services/vault-repo-storage.js';

/**
 * Helpers shared by the integration tests that place pages and compare the
 * namespace trees with the placement list.
 */

const { ObjectId } = mongoose.Types;

/** Fresh group ids, so each test writes namespaces no other test reads. */
export function groups(count: number): string[] {
  return Array.from({ length: count }, () => new ObjectId().toHexString());
}

export const ns = (gid: string): string => `group-${gid}`;

/** The `grantedGroups` field of a pages document granted to `gids`. */
export const grantedGroups = (gids: readonly string[]) =>
  gids.map((gid) => ({ item: new ObjectId(gid), type: 'UserGroup' }));

export const headRef = (namespace: string): string =>
  `refs/namespaces/${namespace}/refs/heads/main`;

/** Every file in the namespace's tree, sorted. */
export async function filesIn(namespace: string): Promise<string[]> {
  const head = await readRef(headRef(namespace));
  if (head == null) {
    return [];
  }
  const out = execFileSync(
    'git',
    ['--git-dir', getRepoPath(), 'ls-tree', '-r', '--name-only', head],
    { encoding: 'utf8' },
  ).trim();
  return out === '' ? [] : out.split('\n').sort();
}

/** Every file path the placement list records in the namespace, sorted. */
export async function recordedFilesIn(namespace: string): Promise<string[]> {
  const docs = await VaultPagePlacementModel.find({
    'targets.namespace': namespace,
  })
    .lean()
    .exec();
  const filePaths = docs.flatMap((doc) =>
    doc.targets
      .filter((target) => target.namespace === namespace)
      .map((target) => target.filePath),
  );
  return [...new Set(filePaths)].sort();
}

export async function expectTreeMatchesList(
  ...namespaces: readonly string[]
): Promise<void> {
  const actual = await Promise.all(
    namespaces.map(async (namespace) => ({
      namespace,
      files: await filesIn(namespace),
      recorded: await recordedFilesIn(namespace),
    })),
  );
  for (const { namespace, files, recorded } of actual) {
    expect(files, namespace).toEqual(recorded);
  }
}

/** Commits a file the placement list does not know of. */
export async function plantUnrecordedFile(
  namespace: string,
  filePath: string,
): Promise<void> {
  const blobOid = await writeBlob(Buffer.from('unrecorded'));
  await withNamespaceLock([namespace], () =>
    applyNamespaceChanges(
      namespace,
      [{ kind: 'write', filePath, blobOid }],
      'plant',
    ),
  );
}
