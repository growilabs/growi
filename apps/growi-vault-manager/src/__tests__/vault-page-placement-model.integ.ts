/**
 * Integration tests for VaultPagePlacementModel (the placement list) against
 * a real MongoDB. The worker's server does not touch this collection, so the
 * tests use its live connection.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import mongoose from 'mongoose';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { VaultPagePlacementModel } from '../models/vault-page-placement.js';
import type {
  PlacementRecord,
  PlacementTarget,
} from '../services/placement/types.js';

function pageId(): string {
  return new mongoose.Types.ObjectId().toHexString();
}

/** Page ids in ascending order. */
function ascendingPageIds(count: number): string[] {
  return Array.from({ length: count }, pageId).sort();
}

const pub = (filePath: string): PlacementTarget => ({
  namespace: 'public',
  filePath,
});
const group = (gid: string, filePath: string): PlacementTarget => ({
  namespace: `group-${gid}`,
  filePath,
});

function byTarget(a: PlacementTarget, b: PlacementTarget): number {
  return `${a.namespace}\0${a.filePath}`.localeCompare(
    `${b.namespace}\0${b.filePath}`,
  );
}

async function recordOf(id: string): Promise<PlacementRecord | undefined> {
  const records = await VaultPagePlacementModel.findByPageIds([id]);
  const record = records.get(id);
  return record == null
    ? undefined
    : { ...record, targets: [...record.targets].sort(byTarget) };
}

/** Records `targets` for a page placed with body rev-1 / blob-1. */
async function place(
  id: string,
  pagePath: string,
  targets: readonly PlacementTarget[],
): Promise<void> {
  await VaultPagePlacementModel.narrow(
    new Map([
      [id, { pagePath, revisionId: 'rev-1', blobOid: 'blob-1', targets }],
    ]),
  );
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'VaultPagePlacementModel (integration)',
  () => {
    beforeAll(async () => {
      await VaultPagePlacementModel.init();
    });

    beforeEach(async () => {
      await VaultPagePlacementModel.deleteMany({});
    });

    describe('widen', () => {
      it('creates a record with no placed body for a page placed for the first time', async () => {
        const id = pageId();

        await VaultPagePlacementModel.widen(
          new Map([[id, { pagePath: '/a', targets: [pub('a.md')] }]]),
        );

        expect(await recordOf(id)).toEqual({
          pageId: id,
          pagePath: '/a',
          revisionId: null,
          blobOid: null,
          targets: [pub('a.md')],
        });
      });

      it('keeps the current targets and adds the new ones, keeping the revision and path but forgetting the blob', async () => {
        const id = pageId();
        const gid = pageId();
        await place(id, '/a', [pub('a.md')]);

        await VaultPagePlacementModel.widen(
          new Map([
            [
              id,
              { pagePath: '/b', targets: [pub('b.md'), group(gid, 'b.md')] },
            ],
          ]),
        );

        expect(await recordOf(id)).toEqual({
          pageId: id,
          pagePath: '/a',
          revisionId: 'rev-1',
          blobOid: null,
          targets: [group(gid, 'b.md'), pub('a.md'), pub('b.md')].sort(
            byTarget,
          ),
        });
      });

      it('does not duplicate a target that is already recorded', async () => {
        const id = pageId();
        await place(id, '/a', [pub('a.md')]);

        await VaultPagePlacementModel.widen(
          new Map([[id, { pagePath: '/a', targets: [pub('a.md')] }]]),
        );

        expect((await recordOf(id))?.targets).toEqual([pub('a.md')]);
      });

      // A non-null blob promises the last placement was narrowed (research.md P19), even when
      // the widen adds no target.
      it('forgets the blob of an existing record even when there is nothing to add', async () => {
        const id = pageId();
        await place(id, '/a', [pub('a.md')]);

        await VaultPagePlacementModel.widen(
          new Map([[id, { pagePath: '/b', targets: [] }]]),
        );

        expect(await recordOf(id)).toEqual({
          pageId: id,
          pagePath: '/a',
          revisionId: 'rev-1',
          blobOid: null,
          targets: [pub('a.md')],
        });
      });

      it('forgets the blobs of several pages in one call, adding targets only where given', async () => {
        const [a, b, c] = ascendingPageIds(3);
        await place(a, '/a', [pub('a.md')]);
        await place(b, '/b', [pub('b.md')]);

        await VaultPagePlacementModel.widen(
          new Map([
            [a, { pagePath: '/a', targets: [pub('a2.md')] }],
            [b, { pagePath: '/b', targets: [] }],
            [c, { pagePath: '/c', targets: [] }],
          ]),
        );

        const records = await VaultPagePlacementModel.findByPageIds([a, b, c]);
        expect([...records.keys()].sort()).toEqual([a, b]);
        expect(records.get(a)?.blobOid).toBeNull();
        expect(records.get(a)?.targets).toHaveLength(2);
        expect(records.get(b)?.blobOid).toBeNull();
        expect(records.get(b)?.targets).toEqual([pub('b.md')]);
      });

      it('creates no record for a page with nothing to add', async () => {
        const id = pageId();

        await VaultPagePlacementModel.widen(
          new Map([[id, { pagePath: '/a', targets: [] }]]),
        );

        expect(await recordOf(id)).toBeUndefined();
      });

      it('does nothing for an empty map', async () => {
        await expect(
          VaultPagePlacementModel.widen(new Map()),
        ).resolves.toBeUndefined();
      });
    });

    describe('narrow', () => {
      it('records the blob again after a widen forgot it', async () => {
        const id = pageId();
        await place(id, '/a', [pub('a.md')]);
        await VaultPagePlacementModel.widen(
          new Map([[id, { pagePath: '/a', targets: [] }]]),
        );
        expect((await recordOf(id))?.blobOid).toBeNull();

        await place(id, '/a', [pub('a.md')]);

        expect((await recordOf(id))?.blobOid).toBe('blob-1');
      });

      it('sets exactly the given targets and placed body after a widen', async () => {
        const id = pageId();
        await place(id, '/a', [pub('a.md')]);
        await VaultPagePlacementModel.widen(
          new Map([[id, { pagePath: '/b', targets: [pub('b.md')] }]]),
        );

        await VaultPagePlacementModel.narrow(
          new Map([
            [
              id,
              {
                pagePath: '/b',
                revisionId: 'rev-2',
                blobOid: 'blob-2',
                targets: [pub('b.md')],
              },
            ],
          ]),
        );

        expect(await recordOf(id)).toEqual({
          pageId: id,
          pagePath: '/b',
          revisionId: 'rev-2',
          blobOid: 'blob-2',
          targets: [pub('b.md')],
        });
      });

      it('deletes the record of a page left with no targets', async () => {
        const id = pageId();
        await place(id, '/a', [pub('a.md')]);

        await VaultPagePlacementModel.narrow(
          new Map([
            [
              id,
              { pagePath: '/a', revisionId: null, blobOid: null, targets: [] },
            ],
          ]),
        );

        expect(await recordOf(id)).toBeUndefined();
      });

      it('writes several pages in one call', async () => {
        const [a, b, c] = ascendingPageIds(3);
        await place(a, '/a', [pub('a.md')]);
        await place(b, '/b', [pub('b.md')]);

        await VaultPagePlacementModel.narrow(
          new Map([
            [
              a,
              { pagePath: '/a', revisionId: null, blobOid: null, targets: [] },
            ],
            [
              b,
              {
                pagePath: '/b2',
                revisionId: 'rev-b',
                blobOid: 'blob-b',
                targets: [pub('b2.md')],
              },
            ],
            [
              c,
              {
                pagePath: '/c',
                revisionId: 'rev-c',
                blobOid: 'blob-c',
                targets: [pub('c.md')],
              },
            ],
          ]),
        );

        const records = await VaultPagePlacementModel.findByPageIds([a, b, c]);
        expect([...records.keys()].sort()).toEqual([b, c]);
        expect(records.get(b)?.targets).toEqual([pub('b2.md')]);
        expect(records.get(c)?.pagePath).toBe('/c');
      });
    });

    describe('findClaimants', () => {
      it('finds every page claiming one of the targets, and only those', async () => {
        const [a, b, c, d] = ascendingPageIds(4);
        const gid = pageId();
        await place(a, '/x', [pub('x.md')]);
        await place(b, '/X', [pub('x.md'), group(gid, 'y.md')]);
        await place(c, '/y', [group(gid, 'y.md')]);
        // Same file path in another namespace, and same namespace with another path.
        await place(d, '/z', [pub('y.md'), group(gid, 'x.md')]);

        const claimants = await VaultPagePlacementModel.findClaimants([
          pub('x.md'),
          group(gid, 'y.md'),
        ]);

        expect(claimants.map((r) => r.pageId).sort()).toEqual([a, b, c]);
      });

      it('returns nothing for no targets', async () => {
        await place(pageId(), '/x', [pub('x.md')]);

        expect(await VaultPagePlacementModel.findClaimants([])).toEqual([]);
      });
    });

    describe('findUnderFolders', () => {
      it('finds the pages with a file at any depth under one of the paths as a folder, in its namespace only', async () => {
        const [a, b, c, d, e] = ascendingPageIds(5);
        const gid = pageId();
        await place(a, '/A.md/B', [pub('A.md/B.md')]);
        await place(b, '/A.md/x/y', [pub('A.md/x/y.md')]);
        // The path itself, as a file, is not under it.
        await place(c, '/A', [pub('A.md')]);
        // The same folder in another namespace, and a sibling sharing the prefix.
        await place(d, '/A.md/C', [group(gid, 'A.md/C.md')]);
        await place(e, '/A.mdx/D', [pub('A.mdx/D.md')]);

        const claimants = await VaultPagePlacementModel.findUnderFolders([
          pub('A.md'),
        ]);

        expect(claimants.map((r) => r.pageId).sort()).toEqual([a, b]);
      });

      it('matches regex metacharacters in the path literally', async () => {
        const [a, b] = ascendingPageIds(2);
        await place(a, '/a.md/x', [pub('a.md/x.md')]);
        await place(b, '/aXmd/x', [pub('aXmd/x.md')]);

        const claimants = await VaultPagePlacementModel.findUnderFolders([
          pub('a.md'),
        ]);

        expect(claimants.map((r) => r.pageId)).toEqual([a]);
      });

      it('returns nothing for no paths', async () => {
        await place(pageId(), '/A.md/B', [pub('A.md/B.md')]);

        expect(await VaultPagePlacementModel.findUnderFolders([])).toEqual([]);
      });
    });

    describe('findAfter', () => {
      async function seedPaths(paths: readonly string[]): Promise<string[]> {
        const ids = ascendingPageIds(paths.length);
        await VaultPagePlacementModel.narrow(
          new Map(
            paths.map((p, i) => [
              ids[i],
              {
                pagePath: p,
                revisionId: 'r',
                blobOid: 'b',
                targets: [pub(`${p}.md`)],
              },
            ]),
          ),
        );
        return ids;
      }

      async function pathsAfter(
        scope: Parameters<typeof VaultPagePlacementModel.findAfter>[0],
        afterId: string | null = null,
        limit = 100,
      ): Promise<string[]> {
        const records = await VaultPagePlacementModel.findAfter(
          scope,
          afterId,
          limit,
        );
        return records.map((r) => r.pagePath);
      }

      it('reads every record in page id order for scope all', async () => {
        await seedPaths(['/b', '/a', '/c']);

        expect(await pathsAfter({ kind: 'all' })).toEqual(['/b', '/a', '/c']);
      });

      it('starts after afterId and stops at limit', async () => {
        const ids = await seedPaths(['/1', '/2', '/3', '/4']);

        expect(await pathsAfter({ kind: 'all' }, ids[1], 1)).toEqual(['/3']);
        expect(await pathsAfter({ kind: 'all' }, ids[3])).toEqual([]);
      });

      it('reads the subtree by the path when last placed, not a sibling sharing the prefix', async () => {
        await seedPaths(['/A', '/A/x', '/AB', '/B/A']);

        expect(await pathsAfter({ kind: 'subtree', pagePath: '/A' })).toEqual([
          '/A',
          '/A/x',
        ]);
      });

      it('reads every record for the subtree of /', async () => {
        await seedPaths(['/', '/a', '/b/c']);

        expect(await pathsAfter({ kind: 'subtree', pagePath: '/' })).toEqual([
          '/',
          '/a',
          '/b/c',
        ]);
      });

      it('matches regex metacharacters in the root literally', async () => {
        await seedPaths(['/a.b', '/a.b/c', '/axb/c']);

        expect(await pathsAfter({ kind: 'subtree', pagePath: '/a.b' })).toEqual(
          ['/a.b', '/a.b/c'],
        );
      });

      it('reads only the record at the exact path for scope page', async () => {
        await seedPaths(['/A', '/A/x']);

        expect(await pathsAfter({ kind: 'page', pagePath: '/A' })).toEqual([
          '/A',
        ]);
      });
    });

    it('deleteAll removes every record', async () => {
      const id = pageId();
      await place(id, '/a', [pub('a.md')]);

      await VaultPagePlacementModel.deleteAll();

      expect(await VaultPagePlacementModel.countDocuments({})).toBe(0);
    });

    it('has the indexes for finding claimants and reading a subtree', async () => {
      const indexes = await VaultPagePlacementModel.collection.indexes();
      const keys = indexes.map((index) => index.key);

      expect(keys).toContainEqual({
        'targets.namespace': 1,
        'targets.filePath': 1,
      });
      expect(keys).toContainEqual({ pagePath: 1 });
    });
  },
);
