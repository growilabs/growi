/**
 * placePages against a real bare repository and a real MongoDB: GROWI pages
 * and revisions are seeded directly, and each test owns the group namespaces
 * it places pages in. The worker's server applies no instruction here (none
 * is issued), so the tests use its live connection.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PageGrant } from '@growi/core';
import { VAULT_PLACEMENT_BATCH_SIZE } from '@growi/core/dist/interfaces/vault';
import mongoose from 'mongoose';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { PageModel } from '../models/page.js';
import { VaultNamespaceStateModel } from '../models/vault-namespace-state.js';
import { VaultPagePlacementModel } from '../models/vault-page-placement.js';
import { placePages } from '../services/placement/index.js';
import type { PlacementRecord } from '../services/placement/types.js';
import {
  applyNamespaceChanges,
  NamespaceChangeConflictError,
  NamespaceStateNotRecordedError,
} from '../services/vault-namespace-builder.js';
import { withNamespaceLock } from '../services/vault-namespace-lock.js';
import {
  getRepoPath,
  readRef,
  writeBlob,
} from '../services/vault-repo-storage.js';
import {
  readFileAtHead,
  revisionFixtures,
} from './setup/instruction-integ-helpers.js';

const { ObjectId } = mongoose.Types;

const BODY_PREFIX = 'page-placer body of ';
const { insertRevision, deleteOwnRevisions } = revisionFixtures(BODY_PREFIX);
const body = (label: string): string => `${BODY_PREFIX}${label}`;

const seededPageIds: string[] = [];

/** Fresh group ids, so each test writes namespaces no other test reads. */
function groups(count: number): string[] {
  return Array.from({ length: count }, () => new ObjectId().toHexString());
}

const ns = (gid: string): string => `group-${gid}`;

/** Page ids in ascending order: the first is the older page. */
function ascendingIds(count: number): mongoose.Types.ObjectId[] {
  return Array.from({ length: count }, () => new ObjectId()).sort((a, b) =>
    a.toHexString().localeCompare(b.toHexString()),
  );
}

const grantedGroups = (gids: readonly string[]) =>
  gids.map((gid) => ({ item: new ObjectId(gid), type: 'UserGroup' }));

interface SeedOptions {
  readonly _id?: mongoose.Types.ObjectId;
  /** Body label of the current revision; null points the page at a revision that does not exist. */
  readonly label?: string | null;
}

/** Seeds a page granted to `gids`, shaped like a document GROWI writes. */
async function seedPage(
  path: string,
  gids: readonly string[],
  { _id = new ObjectId(), label = path }: SeedOptions = {},
): Promise<string> {
  const revision =
    label == null ? new ObjectId() : new ObjectId(await insertRevision(label));
  await PageModel.collection.insertOne({
    _id,
    path,
    grant: PageGrant.GRANT_USER_GROUP,
    grantedUsers: [],
    grantedGroups: grantedGroups(gids),
    revision,
    isEmpty: false,
    status: 'published',
  });
  const id = _id.toHexString();
  seededPageIds.push(id);
  return id;
}

async function updatePage(
  id: string,
  set: Record<string, unknown>,
): Promise<void> {
  await PageModel.collection.updateOne(
    { _id: new ObjectId(id) },
    { $set: set },
  );
}

const movePage = (id: string, path: string) => updatePage(id, { path });
const setGroups = (id: string, gids: readonly string[]) =>
  updatePage(id, { grantedGroups: grantedGroups(gids) });
const deletePage = async (id: string): Promise<void> => {
  await PageModel.collection.deleteOne({ _id: new ObjectId(id) });
};

const headRef = (namespace: string): string =>
  `refs/namespaces/${namespace}/refs/heads/main`;

/** Every file in the namespace's tree, sorted. */
async function filesIn(namespace: string): Promise<string[]> {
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
async function recordedFilesIn(namespace: string): Promise<string[]> {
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

/** The blob of every file in the namespace's tree. */
async function blobsIn(namespace: string): Promise<string[]> {
  const head = await readRef(headRef(namespace));
  if (head == null) {
    return [];
  }
  const out = execFileSync(
    'git',
    ['--git-dir', getRepoPath(), 'ls-tree', '-r', '--object-only', head],
    { encoding: 'utf8' },
  ).trim();
  return out === '' ? [] : out.split('\n');
}

function objectExists(oid: string): boolean {
  try {
    execFileSync('git', ['--git-dir', getRepoPath(), 'cat-file', '-e', oid], {
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

/** Removes a loose object, as `git gc --prune` removes one no tree refers to. */
function pruneLooseObject(oid: string): void {
  fs.rmSync(path.join(getRepoPath(), 'objects', oid.slice(0, 2), oid.slice(2)));
}

/** Commits a file the placement list does not know of. */
async function plantUnrecordedFile(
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

async function removeUnrecordedFile(
  namespace: string,
  filePath: string,
): Promise<void> {
  await withNamespaceLock([namespace], () =>
    applyNamespaceChanges(namespace, [{ kind: 'delete', filePath }], 'unplant'),
  );
}

async function expectStateMatchesRef(
  ...namespaces: readonly string[]
): Promise<void> {
  const actual = await Promise.all(
    namespaces.map(async (namespace) => ({
      namespace,
      recorded: (await VaultNamespaceStateModel.findByNamespace(namespace))
        ?.commitOid,
      head: await readRef(headRef(namespace)),
    })),
  );
  for (const { namespace, recorded, head } of actual) {
    expect(head, namespace).not.toBeNull();
    expect(recorded, namespace).toBe(head);
  }
}

async function expectTreeMatchesList(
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

/** Every file in git is recorded in the list (2.8), though the list may hold more. */
async function expectListCoversTree(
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
    expect(recorded, namespace).toEqual(expect.arrayContaining(files));
  }
}

async function recordOf(id: string): Promise<PlacementRecord | undefined> {
  return (await VaultPagePlacementModel.findByPageIds([id])).get(id);
}

/** Lets the real widen run, then fails before any namespace is written. */
function stopAfterWiden(): void {
  const realWiden = VaultPagePlacementModel.widen.bind(VaultPagePlacementModel);
  vi.spyOn(VaultPagePlacementModel, 'widen').mockImplementationOnce(
    async (entries) => {
      await realWiden(entries);
      throw new Error('stopped after widen');
    },
  );
}

/** Fails the narrow that follows the namespace writes. */
function stopBeforeNarrow(): void {
  vi.spyOn(VaultPagePlacementModel, 'narrow').mockRejectedValueOnce(
    new Error('stopped before narrow'),
  );
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'placePages (integration)',
  () => {
    beforeAll(async () => {
      await VaultPagePlacementModel.init();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    afterAll(async () => {
      await PageModel.collection.deleteMany({
        _id: { $in: seededPageIds.map((id) => new ObjectId(id)) },
      });
      await VaultPagePlacementModel.deleteMany({ _id: { $in: seededPageIds } });
      await deleteOwnRevisions();
    });

    describe('after a page change', () => {
      it('places a page in every namespace it is granted to, with its current body', async () => {
        const [g1, g2] = groups(2);
        const id = await seedPage('/doc', [g1, g2]);

        const result = await placePages([id]);

        expect(await readFileAtHead(ns(g1), 'doc.md')).toBe(body('/doc'));
        expect(await readFileAtHead(ns(g2), 'doc.md')).toBe(body('/doc'));
        expect(result).toEqual({
          placedPageCount: 1,
          touchedNamespaces: [ns(g1), ns(g2)].sort(),
        });
        await expectTreeMatchesList(ns(g1), ns(g2));
      });

      it('removes the file from a namespace the page is no longer granted to', async () => {
        const [g1, g2] = groups(2);
        const id = await seedPage('/doc', [g1, g2]);
        await placePages([id]);

        await setGroups(id, [g1]);
        await placePages([id]);

        expect(await filesIn(ns(g1))).toEqual(['doc.md']);
        expect(await filesIn(ns(g2))).toEqual([]);
        await expectTreeMatchesList(ns(g1), ns(g2));
      });

      it('removes every file of a page deleted completely, and its record', async () => {
        const [g1, g2] = groups(2);
        const id = await seedPage('/doc', [g1, g2]);
        await placePages([id]);

        await deletePage(id);
        await placePages([id]);

        expect(await filesIn(ns(g1))).toEqual([]);
        expect(await filesIn(ns(g2))).toEqual([]);
        expect(await recordOf(id)).toBeUndefined();
      });

      it('moves a renamed page and its descendants, but not a page in the range whose path did not change', async () => {
        const [g1] = groups(1);
        const root = await seedPage('/r', [g1]);
        const child = await seedPage('/r/c', [g1]);
        const kept = await seedPage('/r/keep', [g1]);
        await placePages([root, child, kept]);
        const keptRecord = await VaultPagePlacementModel.findById(kept).lean();

        await movePage(root, '/s');
        await movePage(child, '/s/c');
        await placePages([root, child, kept]);

        expect(await filesIn(ns(g1))).toEqual(
          ['r/keep.md', 's.md', 's/c.md'].sort(),
        );
        expect(await readFileAtHead(ns(g1), 's/c.md')).toBe(body('/r/c'));
        expect(await readFileAtHead(ns(g1), 'r/keep.md')).toBe(body('/r/keep'));
        expect(await VaultPagePlacementModel.findById(kept).lean()).toEqual(
          keptRecord,
        );
        await expectTreeMatchesList(ns(g1));
      });

      it('removes the file of a page whose revision body is missing, without failing', async () => {
        const [g1] = groups(1);
        const placed = await seedPage('/doc', [g1]);
        const neverPlaced = await seedPage('/nobody', [g1], { label: null });
        await placePages([placed, neverPlaced]);
        expect(await filesIn(ns(g1))).toEqual(['doc.md']);

        await updatePage(placed, { revision: new ObjectId() });
        await placePages([placed, neverPlaced]);

        expect(await filesIn(ns(g1))).toEqual([]);
        expect(await recordOf(placed)).toBeUndefined();
        expect(await recordOf(neverPlaced)).toBeUndefined();
      });

      it('writes nothing when placing a page that is already placed as its record says', async () => {
        const [g1] = groups(1);
        const id = await seedPage('/doc', [g1]);
        await placePages([id]);
        const head = await readRef(headRef(ns(g1)));
        const record = await VaultPagePlacementModel.findById(id).lean();

        const result = await placePages([id]);

        expect(result).toEqual({ placedPageCount: 1, touchedNamespaces: [] });
        expect(await readRef(headRef(ns(g1)))).toBe(head);
        expect(await VaultPagePlacementModel.findById(id).lean()).toEqual(
          record,
        );
      });
    });

    describe('pages claiming the same target', () => {
      it('places the older page, keeps the file while a claimant remains, and removes it after the last one leaves', async () => {
        const [g1, g2] = groups(2);
        const [olderId, newerId] = ascendingIds(2);
        const older = await seedPage('/dup', [g1], {
          _id: olderId,
          label: 'older',
        });
        const newer = await seedPage('/dup', [g1], {
          _id: newerId,
          label: 'newer',
        });
        await placePages([newer, older]);
        expect(await readFileAtHead(ns(g1), 'dup.md')).toBe(body('older'));

        await setGroups(older, [g2]);
        await placePages([older]);
        expect(await readFileAtHead(ns(g1), 'dup.md')).toBe(body('newer'));
        expect(await readFileAtHead(ns(g2), 'dup.md')).toBe(body('older'));
        await expectTreeMatchesList(ns(g1), ns(g2));

        await deletePage(newer);
        await placePages([newer]);
        expect(await filesIn(ns(g1))).toEqual([]);
        await expectTreeMatchesList(ns(g1), ns(g2));
      });

      it("writes a remaining claimant's content from its revision, not from the blob its record holds", async () => {
        const [g1, g2] = groups(2);
        const [olderId, newerId] = ascendingIds(2);
        const older = await seedPage('/dup', [g1], {
          _id: olderId,
          label: 'older',
        });
        const newer = await seedPage('/dup', [g1], {
          _id: newerId,
          label: 'newer',
        });
        await placePages([older, newer]);
        // A blob no tree references may have been pruned by gc.
        await VaultPagePlacementModel.updateOne(
          { _id: newer },
          { $set: { blobOid: 'f'.repeat(40) } },
        );

        await setGroups(older, [g2]);
        await placePages([older]);

        expect(await readFileAtHead(ns(g1), 'dup.md')).toBe(body('newer'));
      });

      it('never places the content of a claimant whose placement stopped before narrowing', async () => {
        const [g1, g2] = groups(2);
        const [rId, qId, pId] = ascendingIds(3);
        const r = await seedPage('/x', [g2], { _id: rId, label: 'R' });
        const q = await seedPage('/x', [g1, g2], { _id: qId, label: 'Q1' });
        const p = await seedPage('/x', [g2], { _id: pId, label: 'P' });
        await placePages([r, q, p]);
        expect(await readFileAtHead(ns(g2), 'x.md')).toBe(body('R'));
        // Q's new revision reaches g1, but its record keeps the old revision with no blob.
        await updatePage(q, {
          revision: new ObjectId(await insertRevision('Q2')),
        });
        await setGroups(q, [g1]);
        stopBeforeNarrow();
        await expect(placePages([q])).rejects.toThrow('stopped before narrow');

        await deletePage(r);
        await placePages([r]);

        expect(await readFileAtHead(ns(g2), 'x.md')).toBe(body('P'));
      });

      it('never places the content of a claimant whose DB state no longer places it there, before its own notification', async () => {
        const [g1, g2] = groups(2);
        const [rId, qId, pId] = ascendingIds(3);
        const r = await seedPage('/x', [g2], { _id: rId, label: 'R' });
        const q = await seedPage('/x', [g1, g2], { _id: qId, label: 'Q' });
        const p = await seedPage('/x', [g2], { _id: pId, label: 'P' });
        await placePages([r, q, p]);
        expect(await readFileAtHead(ns(g2), 'x.md')).toBe(body('R'));

        await setGroups(q, [g1]);
        await deletePage(r);
        await placePages([r]);
        expect(await readFileAtHead(ns(g2), 'x.md')).toBe(body('P'));

        await placePages([q]);
        expect(await readFileAtHead(ns(g2), 'x.md')).toBe(body('P'));
        await expectTreeMatchesList(ns(g1), ns(g2));
      });

      it('never places the content of a claimant whose narrow failed after a placement with no file change', async () => {
        const [g1, g2] = groups(2);
        const [rId, qId, pId] = ascendingIds(3);
        const r = await seedPage('/x', [g2], { _id: rId, label: 'R' });
        const q = await seedPage('/x', [g1, g2], { _id: qId, label: 'Q' });
        const p = await seedPage('/x', [g2], { _id: pId, label: 'P' });
        await placePages([r, q, p]);

        // R still owns g2's file, so Q leaving it changes no file: only the narrow runs.
        await setGroups(q, [g1]);
        stopBeforeNarrow();
        await expect(placePages([q])).rejects.toThrow('stopped before narrow');
        expect(await readFileAtHead(ns(g2), 'x.md')).toBe(body('R'));

        await deletePage(r);
        await placePages([r]);
        expect(await readFileAtHead(ns(g2), 'x.md')).toBe(body('P'));

        await placePages([q]);
        expect(await readFileAtHead(ns(g2), 'x.md')).toBe(body('P'));
        await expectTreeMatchesList(ns(g1), ns(g2));
      });

      it('writes again a blob it reuses from a record, which gc may have pruned', async () => {
        const [g1] = groups(1);
        const [olderId, newerId] = ascendingIds(2);
        await seedPage('/x', [g1], { _id: olderId, label: 'older' });
        const newer = await seedPage('/x', [g1], {
          _id: newerId,
          label: 'newer',
        });
        await placePages([olderId.toHexString(), newer]);
        // No tree refers to the blob of a claimant that does not own its target.
        const blobOid = (await recordOf(newer))?.blobOid;
        if (blobOid == null) {
          throw new Error('the non-owner has no recorded blob');
        }
        pruneLooseObject(blobOid);
        expect(objectExists(blobOid)).toBe(false);

        await movePage(newer, '/y');
        await placePages([newer]);

        expect(await readFileAtHead(ns(g1), 'y.md')).toBe(body('newer'));
        for (const oid of await blobsIn(ns(g1))) {
          expect(objectExists(oid), oid).toBe(true);
        }
        await expectTreeMatchesList(ns(g1));
      });

      it('places no file, without failing, for a page whose reused blob cannot be written again because its body is gone', async () => {
        const [g1] = groups(1);
        const [olderId, newerId] = ascendingIds(2);
        await seedPage('/x', [g1], { _id: olderId, label: 'older' });
        const newer = await seedPage('/x', [g1], {
          _id: newerId,
          label: 'newer',
        });
        await placePages([olderId.toHexString(), newer]);
        const page = await PageModel.collection.findOne({ _id: newerId });
        await mongoose.connection
          .collection('revisions')
          .deleteOne({ _id: page?.revision });

        await movePage(newer, '/y');
        await placePages([newer]);

        expect(await filesIn(ns(g1))).toEqual(['x.md']);
        expect(await recordOf(newer)).toBeUndefined();
        await expectTreeMatchesList(ns(g1));
      });
    });

    describe('a file and a folder of the same name', () => {
      it('lets a folder placed later win over the file, and places the file again once the folder is empty', async () => {
        const [g1] = groups(1);
        const file = await seedPage('/A', [g1]);
        const folder = await seedPage('/A.md/B', [g1]);
        await placePages([file]);

        // Only the folder's page is notified: the file's page is placed again in the same call.
        await placePages([folder]);
        expect(await filesIn(ns(g1))).toEqual(['A.md/B.md']);
        expect(await recordOf(file)).toBeUndefined();
        await expectTreeMatchesList(ns(g1));

        await deletePage(folder);
        await placePages([folder]);
        expect(await filesIn(ns(g1))).toEqual([]);
        await placePages([file]);
        expect(await filesIn(ns(g1))).toEqual(['A.md']);
        await expectTreeMatchesList(ns(g1));
      });

      it('does not place a file where a folder already stands', async () => {
        const [g1] = groups(1);
        const file = await seedPage('/A', [g1]);
        const folder = await seedPage('/A.md/B', [g1]);
        await placePages([folder]);

        await placePages([file]);
        expect(await filesIn(ns(g1))).toEqual(['A.md/B.md']);
        expect(await recordOf(file)).toBeUndefined();
        await expectTreeMatchesList(ns(g1));

        await deletePage(folder);
        await placePages([folder]);
        await placePages([file]);
        expect(await filesIn(ns(g1))).toEqual(['A.md']);
        await expectTreeMatchesList(ns(g1));
      });

      it('keeps the shared file of a claimant that lost another target to a folder when a co-claimant leaves', async () => {
        const [g1, g2] = groups(2);
        const [qId, pId] = ascendingIds(2);
        const folder = await seedPage('/A.md/B', [g1]);
        const q = await seedPage('/A', [g1, g2], { _id: qId, label: 'Q' });
        const p = await seedPage('/A', [g2], { _id: pId, label: 'P' });
        await placePages([folder, q, p]);
        expect(await filesIn(ns(g1))).toEqual(['A.md/B.md']);
        expect(await readFileAtHead(ns(g2), 'A.md')).toBe(body('Q'));

        await setGroups(p, [g1]);
        await placePages([p]);
        expect(await readFileAtHead(ns(g2), 'A.md')).toBe(body('Q'));

        await placePages([q]);
        expect(await readFileAtHead(ns(g2), 'A.md')).toBe(body('Q'));
        await expectTreeMatchesList(ns(g1), ns(g2));
      });

      it('lets the folder win when both pages are placed in one call', async () => {
        const [g1] = groups(1);
        const file = await seedPage('/A', [g1]);
        const folder = await seedPage('/A.md/B', [g1]);

        await placePages([file, folder]);

        expect(await filesIn(ns(g1))).toEqual(['A.md/B.md']);
        await expectTreeMatchesList(ns(g1));
      });
    });

    describe('order and duplicates of notifications', () => {
      it('ends in the latest DB state whatever the order and repetition of the notifications', async () => {
        const [g1, g2] = groups(2);
        const p = await seedPage('/x', [g1]);
        const q = await seedPage('/y', [g1]);
        // A notification issued before the change is applied after it.
        await placePages([q, p, p]);
        await setGroups(p, [g2]);
        await movePage(q, '/z');

        await placePages([p, q, q, p]);
        await placePages([q]);

        expect(await filesIn(ns(g1))).toEqual(['z.md']);
        expect(await filesIn(ns(g2))).toEqual(['x.md']);
        await expectTreeMatchesList(ns(g1), ns(g2));
      });

      it('counts a page notified more than once as one, and refuses more pages than the batch size', async () => {
        const [g1] = groups(1);
        const id = await seedPage('/doc', [g1]);

        const result = await placePages(
          Array.from({ length: VAULT_PLACEMENT_BATCH_SIZE + 1 }, () => id),
        );
        expect(result.placedPageCount).toBe(1);

        const tooMany = Array.from(
          { length: VAULT_PLACEMENT_BATCH_SIZE + 1 },
          () => new ObjectId().toHexString(),
        );
        await expect(placePages(tooMany)).rejects.toThrow();
      });
    });

    describe('a placement stopped half way', () => {
      it('leaves no file behind when stopped after the namespace writes and run again', async () => {
        const [g1, g2] = groups(2);
        const id = await seedPage('/a', [g1, g2]);
        await placePages([id]);

        await setGroups(id, [g1]);
        await movePage(id, '/b');
        stopBeforeNarrow();
        await expect(placePages([id])).rejects.toThrow('stopped before narrow');
        await expectListCoversTree(ns(g1), ns(g2));

        await placePages([id]);
        expect(await filesIn(ns(g1))).toEqual(['b.md']);
        expect(await filesIn(ns(g2))).toEqual([]);
        await expectTreeMatchesList(ns(g1), ns(g2));
      });

      it('writes the new target of a page renamed without a new revision when retried after a stop before the writes', async () => {
        const [g1] = groups(1);
        const id = await seedPage('/p1', [g1]);
        await placePages([id]);

        await movePage(id, '/p2');
        stopAfterWiden();
        await expect(placePages([id])).rejects.toThrow('stopped after widen');
        await placePages([id]);

        expect(await filesIn(ns(g1))).toEqual(['p2.md']);
        expect(await readFileAtHead(ns(g1), 'p2.md')).toBe(body('/p1'));
        await expectTreeMatchesList(ns(g1));
      });

      it('writes the namespace a grant widening adds when retried after a stop before the writes', async () => {
        const [g1, g2] = groups(2);
        const id = await seedPage('/doc', [g1]);
        await placePages([id]);

        await setGroups(id, [g1, g2]);
        stopAfterWiden();
        await expect(placePages([id])).rejects.toThrow('stopped after widen');
        await placePages([id]);

        expect(await readFileAtHead(ns(g2), 'doc.md')).toBe(body('/doc'));
        await expectTreeMatchesList(ns(g1), ns(g2));
      });

      it('writes the file again for a page restored from the trash after a stop before narrowing its removal', async () => {
        const [g1] = groups(1);
        const id = await seedPage('/t', [g1]);
        await placePages([id]);

        await movePage(id, '/trash/t');
        stopBeforeNarrow();
        await expect(placePages([id])).rejects.toThrow('stopped before narrow');
        expect(await filesIn(ns(g1))).toEqual([]);

        await movePage(id, '/t');
        await placePages([id]);

        expect(await readFileAtHead(ns(g1), 't.md')).toBe(body('/t'));
        await expectTreeMatchesList(ns(g1));
      });

      it('records the namespace state once the ref has moved even when recording failed at first', async () => {
        const [g1] = groups(1);
        const id = await seedPage('/doc', [g1]);
        vi.spyOn(
          VaultNamespaceStateModel,
          'upsertNamespace',
        ).mockRejectedValueOnce(new Error('state store unavailable'));

        await placePages([id]);

        const state = await VaultNamespaceStateModel.findByNamespace(ns(g1));
        expect(state?.commitOid).toBe(await readRef(headRef(ns(g1))));
        expect((await recordOf(id))?.blobOid).not.toBeNull();
      });

      it('rethrows the recording failure, leaving the record widened, when recording fails again after the lock is released', async () => {
        const [g1] = groups(1);
        const id = await seedPage('/doc', [g1]);
        vi.spyOn(VaultNamespaceStateModel, 'upsertNamespace')
          .mockRejectedValueOnce(new Error('state store unavailable'))
          .mockRejectedValueOnce(new Error('state store still unavailable'));

        const placing = placePages([id]);

        await expect(placing).rejects.toBeInstanceOf(
          NamespaceStateNotRecordedError,
        );
        expect(await readFileAtHead(ns(g1), 'doc.md')).toBe(body('/doc'));
        expect(await recordOf(id)).toMatchObject({
          blobOid: null,
          targets: [{ namespace: ns(g1), filePath: 'doc.md' }],
        });
      });

      it('records the state of every namespace written, whichever recordings failed', async () => {
        const [ga, gb] = groups(2).sort();
        const id = await seedPage('/doc', [ga, gb]);
        // Each namespace's commit, then each completion after the lock, fails once.
        const stateWrites = vi.spyOn(
          VaultNamespaceStateModel,
          'upsertNamespace',
        );
        for (let i = 0; i < 4; i++) {
          stateWrites.mockRejectedValueOnce(
            new Error('state store unavailable'),
          );
        }

        const error = await placePages([id]).then(
          () => undefined,
          (rejection: unknown) => rejection,
        );

        expect(error).toBeInstanceOf(NamespaceStateNotRecordedError);
        if (!(error instanceof NamespaceStateNotRecordedError)) {
          return;
        }
        await error.completeRecording();
        await expectStateMatchesRef(ns(ga), ns(gb));
      });

      it('records the state of a namespace written before another namespace fails', async () => {
        const [ga, gb] = groups(2).sort();
        const id = await seedPage('/doc', [ga, gb]);
        await plantUnrecordedFile(ns(gb), 'doc.md/unrecorded.md');
        vi.spyOn(
          VaultNamespaceStateModel,
          'upsertNamespace',
        ).mockRejectedValueOnce(new Error('state store unavailable'));

        await expect(placePages([id])).rejects.toBeInstanceOf(
          NamespaceChangeConflictError,
        );

        await expectStateMatchesRef(ns(ga), ns(gb));
      });

      it('leaves no unrecorded file when stopped between two namespaces and run again', async () => {
        const [ga, gb] = groups(2).sort();
        const id = await seedPage('/doc', [ga, gb]);
        await plantUnrecordedFile(ns(gb), 'doc.md/unrecorded.md');

        await expect(placePages([id])).rejects.toBeInstanceOf(
          NamespaceChangeConflictError,
        );
        expect(await filesIn(ns(ga))).toEqual(['doc.md']);
        await expectListCoversTree(ns(ga));

        await removeUnrecordedFile(ns(gb), 'doc.md/unrecorded.md');
        await placePages([id]);
        expect(await readFileAtHead(ns(gb), 'doc.md')).toBe(body('/doc'));
        await expectTreeMatchesList(ns(ga), ns(gb));
        await expectStateMatchesRef(ns(ga), ns(gb));
      });
    });
  },
);
