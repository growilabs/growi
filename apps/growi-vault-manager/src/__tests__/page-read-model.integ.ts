/**
 * Integration tests for the read-only PageModel against a real MongoDB.
 *
 * Pages are seeded through the native collection, shaped like the documents
 * GROWI writes (including fields the model does not declare).
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import { PageGrant } from '@growi/core';
import mongoose from 'mongoose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PageModel } from '../models/page.js';

const { ObjectId } = mongoose.Types;

type RawPage = {
  _id?: mongoose.Types.ObjectId;
  path: string;
  grant?: number;
  grantedUsers?: (mongoose.Types.ObjectId | null)[];
  grantedGroups?: { item: mongoose.Types.ObjectId; type: string }[];
  revision?: mongoose.Types.ObjectId;
  isEmpty?: boolean | null;
  parent?: mongoose.Types.ObjectId | null;
};

/** Ids in ascending order, so `_id` order equals insertion order in a test. */
function ascendingIds(count: number): mongoose.Types.ObjectId[] {
  return Array.from({ length: count }, () => new ObjectId()).sort((a, b) =>
    a.toHexString().localeCompare(b.toHexString()),
  );
}

async function seedPaths(paths: readonly string[]): Promise<string[]> {
  const ids = ascendingIds(paths.length);
  await PageModel.collection.insertMany(
    paths.map((path, i) => ({
      _id: ids[i],
      path,
      grant: 1,
      grantedUsers: [],
      grantedGroups: [],
      revision: new ObjectId(),
      isEmpty: false,
      status: 'published',
      parent: new ObjectId(),
      descendantCount: 0,
    })),
  );
  return ids.map((id) => id.toHexString());
}

async function seed(page: RawPage): Promise<string> {
  const _id = page._id ?? new ObjectId();
  await PageModel.collection.insertOne({ status: 'published', ...page, _id });
  return _id.toHexString();
}

async function pathsAfter(
  scope: Parameters<typeof PageModel.findRecordsAfter>[0],
  afterId: string | null = null,
  limit = 100,
): Promise<string[]> {
  const records = await PageModel.findRecordsAfter(scope, afterId, limit);
  return records.map((r) => r.path);
}

// mongoose types readPreference as a string; `.read()` stores a ReadPreference.
function readPreferenceMode(preference: unknown): unknown {
  return preference instanceof mongoose.mongo.ReadPreference
    ? preference.mode
    : preference;
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'PageModel (integration)',
  () => {
    beforeEach(async () => {
      await PageModel.collection.deleteMany({});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    describe('findRecordsByIds', () => {
      it('maps a group page to a PageRecord with string ids', async () => {
        const groupA = new ObjectId();
        const groupB = new ObjectId();
        const revision = new ObjectId();
        const id = await seed({
          path: '/team/doc',
          grant: 5,
          grantedUsers: [],
          grantedGroups: [
            { item: groupA, type: 'UserGroup' },
            { item: groupB, type: 'ExternalUserGroup' },
          ],
          revision,
          isEmpty: false,
        });

        const records = await PageModel.findRecordsByIds([id]);

        expect(records).toEqual([
          {
            _id: id,
            path: '/team/doc',
            grant: 5,
            grantedUserIds: [],
            grantedGroupIds: [groupA.toHexString(), groupB.toHexString()],
            revisionId: revision.toHexString(),
            isEmpty: false,
          },
        ]);
      });

      it('reads an only-me page and drops null granted users', async () => {
        const owner = new ObjectId();
        const id = await seed({
          path: '/me',
          grant: 4,
          grantedUsers: [owner, null],
          grantedGroups: [],
          revision: new ObjectId(),
        });

        const [record] = await PageModel.findRecordsByIds([id]);

        expect(record.grantedUserIds).toEqual([owner.toHexString()]);
      });

      it('reads a v4-style page without revision, isEmpty or grant arrays', async () => {
        const id = await seed({ path: '/legacy', grant: 1, isEmpty: null });

        const [record] = await PageModel.findRecordsByIds([id]);

        expect(record).toEqual({
          _id: id,
          path: '/legacy',
          grant: 1,
          grantedUserIds: [],
          grantedGroupIds: [],
          revisionId: null,
          isEmpty: false,
        });
      });

      it('reads an empty page as isEmpty', async () => {
        const id = await seed({ path: '/empty', grant: 1, isEmpty: true });

        const [record] = await PageModel.findRecordsByIds([id]);

        expect(record.isEmpty).toBe(true);
      });

      it('returns only the pages that exist and ignores malformed ids', async () => {
        const [a, b] = await seedPaths(['/a', '/b']);
        const missing = new ObjectId().toHexString();

        const records = await PageModel.findRecordsByIds([
          a,
          'not-an-oid',
          '',
          missing,
          b,
        ]);

        expect(records.map((r) => r._id).sort()).toEqual([a, b].sort());
      });

      it('returns nothing for an empty id list', async () => {
        await seedPaths(['/a']);

        expect(await PageModel.findRecordsByIds([])).toEqual([]);
      });
    });

    describe('pages with malformed ids (read without casting)', () => {
      const validGroup = new ObjectId();
      const validUser = new ObjectId();
      const validRevision = new ObjectId();

      async function seedMalformedAndNormal(): Promise<{
        ids: string[];
        normalId: string;
      }> {
        const [nullItem, badUser, badRevision, normal] = ascendingIds(4);
        await PageModel.collection.insertMany([
          {
            _id: nullItem,
            path: '/null-item',
            grant: 5,
            grantedGroups: [
              { item: null },
              { item: validGroup },
              {},
              // A well-formed id stored as a string matches no apps/app grant query.
              { item: new ObjectId().toHexString() },
              null,
            ],
            revision: validRevision,
            isEmpty: false,
          },
          {
            _id: badUser,
            path: '/bad-user',
            grant: 4,
            grantedUsers: [
              'not-an-id',
              validUser,
              new ObjectId().toHexString(),
            ],
            revision: validRevision,
            isEmpty: false,
          },
          {
            _id: badRevision,
            path: '/bad-revision',
            grant: 1,
            revision: new ObjectId().toHexString(),
            isEmpty: false,
          },
          {
            _id: normal,
            path: '/normal',
            grant: 1,
            grantedUsers: [],
            grantedGroups: [],
            revision: validRevision,
            isEmpty: false,
          },
        ]);
        return {
          ids: [nullItem, badUser, badRevision, normal].map((id) =>
            id.toHexString(),
          ),
          normalId: normal.toHexString(),
        };
      }

      function expectMalformedDropped(
        records: Awaited<ReturnType<typeof PageModel.findRecordsByIds>>,
        normalId: string,
      ): void {
        const byPath = new Map(records.map((r) => [r.path, r]));
        expect([...byPath.keys()].sort()).toEqual([
          '/bad-revision',
          '/bad-user',
          '/normal',
          '/null-item',
        ]);
        expect(byPath.get('/null-item')?.grantedGroupIds).toEqual([
          validGroup.toHexString(),
        ]);
        expect(byPath.get('/bad-user')?.grantedUserIds).toEqual([
          validUser.toHexString(),
        ]);
        expect(byPath.get('/bad-revision')?.revisionId).toBeNull();
        expect(byPath.get('/normal')).toEqual({
          _id: normalId,
          path: '/normal',
          grant: 1,
          grantedUserIds: [],
          grantedGroupIds: [],
          revisionId: validRevision.toHexString(),
          isEmpty: false,
        });
      }

      it('findRecordsByIds drops the malformed ids and keeps every page', async () => {
        const { ids, normalId } = await seedMalformedAndNormal();

        const records = await PageModel.findRecordsByIds(ids);

        expectMalformedDropped(records, normalId);
      });

      it('findRecordsAfter drops the malformed ids and keeps every page', async () => {
        const { normalId } = await seedMalformedAndNormal();

        const records = await PageModel.findRecordsAfter(
          { kind: 'all' },
          null,
          100,
        );

        expectMalformedDropped(records, normalId);
      });
    });

    describe('findRecordsAfter', () => {
      it('reads every page in _id order for scope all', async () => {
        await seedPaths(['/b', '/a', '/c/d']);

        expect(await pathsAfter({ kind: 'all' })).toEqual(['/b', '/a', '/c/d']);
      });

      it('starts after afterId and stops at limit', async () => {
        const ids = await seedPaths(['/1', '/2', '/3', '/4']);

        expect(await pathsAfter({ kind: 'all' }, ids[0], 2)).toEqual([
          '/2',
          '/3',
        ]);
        expect(await pathsAfter({ kind: 'all' }, ids[3], 2)).toEqual([]);
      });

      it('reads the root and its descendants for a subtree, but not a sibling sharing the prefix', async () => {
        await seedPaths(['/A', '/A/x', '/A/x/y', '/AB', '/AB/z', '/B']);

        expect(await pathsAfter({ kind: 'subtree', pagePath: '/A' })).toEqual([
          '/A',
          '/A/x',
          '/A/x/y',
        ]);
      });

      it('treats a trailing slash on the subtree root like the root itself', async () => {
        await seedPaths(['/A', '/A/x', '/AB']);

        expect(await pathsAfter({ kind: 'subtree', pagePath: '/A/' })).toEqual([
          '/A',
          '/A/x',
        ]);
      });

      it('reads every page for the subtree of /', async () => {
        await seedPaths(['/', '/a', '/b/c']);

        expect(await pathsAfter({ kind: 'subtree', pagePath: '/' })).toEqual([
          '/',
          '/a',
          '/b/c',
        ]);
      });

      it('matches regex metacharacters in the subtree root literally', async () => {
        await seedPaths(['/a+b(c)', '/a+b(c)/d', '/aab(c)/d', '/a+b(c)x']);

        expect(
          await pathsAfter({ kind: 'subtree', pagePath: '/a+b(c)' }),
        ).toEqual(['/a+b(c)', '/a+b(c)/d']);
      });

      it('matches a root containing non-ASCII whitespace', async () => {
        await seedPaths(['/日本　語', '/日本　語/子', '/other']);

        expect(
          await pathsAfter({ kind: 'subtree', pagePath: '/日本　語' }),
        ).toEqual(['/日本　語', '/日本　語/子']);
      });

      it('reads only the page at the exact path for scope page', async () => {
        await seedPaths(['/A', '/A/x', '/AB']);

        expect(await pathsAfter({ kind: 'page', pagePath: '/A' })).toEqual([
          '/A',
        ]);
      });
    });

    describe('countNonEmptyInScope', () => {
      it('counts the root and the pages under a subtree, leaving out empty pages', async () => {
        await seedPaths(['/A', '/A/x/y', '/AB', '/B']);
        await seed({ path: '/A/x', isEmpty: true, parent: new ObjectId() });
        await seed({ path: '/A/v4', isEmpty: null, parent: new ObjectId() });

        expect(
          await PageModel.countNonEmptyInScope(
            { kind: 'subtree', pagePath: '/A' },
            100,
          ),
        ).toBe(3);
      });

      it('counts the page at the exact path for scope page, and every page for scope all', async () => {
        await seedPaths(['/A', '/A/x', '/B']);
        await seed({ path: '/C', isEmpty: true, parent: new ObjectId() });

        expect(
          await PageModel.countNonEmptyInScope(
            { kind: 'page', pagePath: '/A' },
            100,
          ),
        ).toBe(1);
        expect(await PageModel.countNonEmptyInScope({ kind: 'all' }, 100)).toBe(
          3,
        );
      });

      it('leaves out pages outside the page tree, which descendantCount does not reach', async () => {
        await seedPaths(['/A', '/A/x']);
        await seed({
          path: '/A/link',
          grant: PageGrant.GRANT_RESTRICTED,
          revision: new ObjectId(),
          isEmpty: false,
          parent: null,
        });
        await seed({
          path: '/A/unmigrated',
          grant: PageGrant.GRANT_PUBLIC,
          revision: new ObjectId(),
          isEmpty: false,
        });

        expect(
          await PageModel.countNonEmptyInScope(
            { kind: 'subtree', pagePath: '/A' },
            100,
          ),
        ).toBe(2);
      });

      it('stops counting at limit', async () => {
        await seedPaths(['/1', '/2', '/3', '/4']);

        expect(await PageModel.countNonEmptyInScope({ kind: 'all' }, 2)).toBe(
          2,
        );
      });
    });

    it('issues every query with the primary read preference', async () => {
      const id = (await seedPaths(['/a']))[0];
      const modes: unknown[] = [];
      const originalExec = mongoose.Query.prototype.exec;
      vi.spyOn(mongoose.Query.prototype, 'exec').mockImplementation(function (
        this: mongoose.Query<unknown, unknown>,
        ...args: []
      ) {
        modes.push(readPreferenceMode(this.getOptions().readPreference));
        return originalExec.apply(this, args);
      });

      await PageModel.findRecordsByIds([id]);
      await PageModel.findRecordsAfter({ kind: 'all' }, null, 10);
      await PageModel.findRecordsAfter(
        { kind: 'subtree', pagePath: '/a' },
        id,
        10,
      );
      await PageModel.countNonEmptyInScope(
        { kind: 'subtree', pagePath: '/a' },
        10,
      );

      expect(modes).toHaveLength(4);
      expect(new Set(modes)).toEqual(new Set(['primary']));
    });
  },
);
