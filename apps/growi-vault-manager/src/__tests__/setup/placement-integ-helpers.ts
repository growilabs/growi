import { execFileSync } from 'node:child_process';
import { PageGrant } from '@growi/core';
import mongoose from 'mongoose';
import { expect, vi } from 'vitest';

import { PageModel } from '../../models/page.js';
import { VaultPagePlacementModel } from '../../models/vault-page-placement.js';
import { applyNamespaceChanges } from '../../services/vault-namespace-builder.js';
import { withNamespaceLock } from '../../services/vault-namespace-lock.js';
import {
  getRepoPath,
  readRef,
  writeBlob,
} from '../../services/vault-repo-storage.js';
import { revisionFixtures } from './instruction-integ-helpers.js';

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

export type PageFixtures = {
  /** Inserts a page granted to one group, at a revision whose body is the prefix + label; returns its id. */
  readonly seedPage: (
    path: string,
    gid: string,
    label: string,
  ) => Promise<string>;
  /** Moves the page to a new revision whose body is the prefix + label. */
  readonly revisePage: (pageId: string, label: string) => Promise<void>;
  /** Deletes the pages and revisions this fixture inserted. */
  readonly deleteOwnPages: () => Promise<void>;
};

/** `bodyPrefix` marks one file's revisions, so its cleanup leaves other files' data alone. */
export function pageFixtures(bodyPrefix: string): PageFixtures {
  const { insertRevision, deleteOwnRevisions } = revisionFixtures(bodyPrefix);
  const pageIds: mongoose.Types.ObjectId[] = [];
  return {
    async seedPage(path, gid, label) {
      const _id = new ObjectId();
      pageIds.push(_id);
      await PageModel.collection.insertOne({
        _id,
        path,
        grant: PageGrant.GRANT_USER_GROUP,
        grantedUsers: [],
        grantedGroups: grantedGroups([gid]),
        revision: new ObjectId(await insertRevision(label)),
        isEmpty: false,
        status: 'published',
        parent: new ObjectId(),
      });
      return _id.toHexString();
    },
    async revisePage(pageId, label) {
      await PageModel.collection.updateOne(
        { _id: new ObjectId(pageId) },
        { $set: { revision: new ObjectId(await insertRevision(label)) } },
      );
    },
    async deleteOwnPages() {
      await PageModel.collection.deleteMany({
        _id: { $in: pageIds.splice(0) },
      });
      await deleteOwnRevisions();
    },
  };
}

const placementReadHooks = new Map<string, () => Promise<void>>();

/**
 * Runs `onRead` before each read of the page for its placement (numbered
 * from 1); a rejection from it fails that placement. Other pages are read
 * normally. Several pages can be intercepted at once; vi.restoreAllMocks()
 * ends every interception.
 */
export function interceptPlacementReads(
  pageId: string,
  onRead: (call: number) => Promise<void>,
): void {
  if (!vi.isMockFunction(PageModel.findRecordsByIds)) {
    placementReadHooks.clear();
    const read = PageModel.findRecordsByIds.bind(PageModel);
    vi.spyOn(PageModel, 'findRecordsByIds').mockImplementation(async (ids) => {
      for (const id of ids) {
        // biome-ignore lint/performance/noAwaitInLoops: hooks run in the order of the ids
        await placementReadHooks.get(id)?.();
      }
      return read(ids);
    });
  }
  let calls = 0;
  placementReadHooks.set(pageId, () => {
    calls += 1;
    return onRead(calls);
  });
}
