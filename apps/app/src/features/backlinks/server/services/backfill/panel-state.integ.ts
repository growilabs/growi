import mongoose, { Types } from 'mongoose';

import type { Prisma } from '~/generated/prisma/client';
import type { PageModel } from '~/server/models/page';
import PageModelFactory from '~/server/models/page';
import { prisma } from '~/utils/prisma';

import { throwOnWriteErrors } from '../../models/throw-on-write-errors';
import { readBacklinksIndexState } from './panel-state';
import { isSkippedEntryDone } from './skipped-pages';
import { findWalkablePageRevisions } from './walkable-page-revisions';

const COLLECTION = 'pagelinkbackfilljobs';

let Page: PageModel;

beforeAll(() => {
  Page = PageModelFactory(null);
});

const patchJob = async (set: Prisma.InputJsonObject): Promise<void> => {
  const result = await prisma.$runCommandRaw({
    update: COLLECTION,
    updates: [{ q: {}, u: { $set: set } }],
  });
  throwOnWriteErrors(result, 'test patch of the job document');
};

interface PageFixture {
  readonly revision?: Types.ObjectId;
  readonly status?: string;
  readonly isEmpty?: boolean;
}

// Removed after each test, since this database is shared with the other files of the worker.
const insertedPageIds: Types.ObjectId[] = [];

afterEach(async () => {
  await mongoose.connection
    .collection('pages')
    .deleteMany({ _id: { $in: insertedPageIds.splice(0) } });
});

// Straight to the collection: the existence query reads only these fields, and the ids are
// fresh, so pages other tests in this database left behind never match.
const insertPage = async ({
  revision,
  status = 'published',
  isEmpty = false,
}: PageFixture): Promise<Types.ObjectId> => {
  const _id = new Types.ObjectId();
  insertedPageIds.push(_id);
  await mongoose.connection.collection('pages').insertOne({
    _id,
    path: `/panel-state/${_id.toString()}`,
    status,
    isEmpty,
    ...(revision != null ? { revision } : {}),
  });
  return _id;
};

interface EntryFixture {
  readonly pageId: Types.ObjectId;
  readonly revisionId: Types.ObjectId | null;
}

const storeEntries = (entries: readonly EntryFixture[]) =>
  patchJob({
    skippedPageEntries: entries.map((entry, i) => ({
      pageId: { $oid: entry.pageId.toString() },
      revisionId:
        entry.revisionId != null ? { $oid: entry.revisionId.toString() } : null,
      reason: i % 2 === 0 ? 'over_cap' : 'failed',
      skippedAt: { $date: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() },
    })),
  });

/** Whether any entry is not done by the done rule the admin's count and a run apply. */
const anyNotDoneByTheDoneRule = async (
  entries: readonly EntryFixture[],
): Promise<boolean> => {
  const walkable = await findWalkablePageRevisions(
    entries.map((entry) => entry.pageId.toString()),
  );
  return entries.some(
    (entry) =>
      !isSkippedEntryDone(
        { revisionId: entry.revisionId?.toString() ?? null },
        walkable.get(entry.pageId.toString()),
      ),
  );
};

describe('readBacklinksIndexState (integration)', () => {
  beforeEach(async () => {
    await prisma.pagelinkbackfilljobs.deleteMany({});
  });

  // The panel's read is served to every reader, so it must stay a read: the boot upsert
  // that the admin endpoints run would turn each panel view into a write.
  it('reads a missing job document as not built and leaves it missing', async () => {
    const state = await readBacklinksIndexState();

    expect(state).toEqual({
      coverage: 'none',
      coveredSince: null,
      hasSkippedPages: false,
    });
    expect(await prisma.pagelinkbackfilljobs.count()).toBe(0);
  });

  it('summarizes the stored job document', async () => {
    await prisma.pagelinkbackfilljobs.ensureExists();
    const result = await prisma.$runCommandRaw({
      update: COLLECTION,
      updates: [
        {
          q: {},
          u: {
            $set: {
              status: 'running',
              coverage: 'partial',
              coveredSince: { $date: '2026-03-01T12:00:00.000Z' },
              lastError: 'must not reach a reader',
            },
          },
        },
      ],
    });
    throwOnWriteErrors(result, 'test patch of the job document');

    const state = await readBacklinksIndexState();

    expect(state).toEqual({
      coverage: 'partial',
      coveredSince: '2026-03-01T12:00:00.000Z',
      hasSkippedPages: false,
    });
  });

  describe('hasSkippedPages', () => {
    beforeEach(async () => {
      await prisma.pagelinkbackfilljobs.ensureExists();
      await patchJob({ status: 'complete', coverage: 'all' });
    });

    it('is false with no entry recorded, without reading any page', async () => {
      const findOne = vi.spyOn(Page, 'findOne');
      onTestFinished(() => findOne.mockRestore());

      const state = await readBacklinksIndexState();

      expect(state).toEqual({
        coverage: 'all',
        coveredSince: null,
        hasSkippedPages: false,
      });
      expect(findOne).not.toHaveBeenCalled();
    });

    it('is false for a document written before the entries existed, without reading any page', async () => {
      const result = await prisma.$runCommandRaw({
        update: COLLECTION,
        updates: [{ q: {}, u: { $unset: { skippedPageEntries: '' } } }],
      });
      throwOnWriteErrors(result, 'test patch of the job document');
      const findOne = vi.spyOn(Page, 'findOne');
      onTestFinished(() => findOne.mockRestore());

      expect(await readBacklinksIndexState()).toMatchObject({
        hasSkippedPages: false,
      });
      expect(findOne).not.toHaveBeenCalled();
    });

    it('reads the pages with one query while an entry is recorded', async () => {
      const revision = new Types.ObjectId();
      await storeEntries([
        { pageId: await insertPage({ revision }), revisionId: revision },
      ]);
      const findOne = vi.spyOn(Page, 'findOne');
      onTestFinished(() => findOne.mockRestore());

      expect(await readBacklinksIndexState()).toMatchObject({
        hasSkippedPages: true,
      });
      expect(findOne).toHaveBeenCalledTimes(1);
    });

    it('is true, the safe direction, when reading the pages fails', async () => {
      const revision = new Types.ObjectId();
      await storeEntries([
        // Done: its body was saved since the skip.
        {
          pageId: await insertPage({ revision }),
          revisionId: new Types.ObjectId(),
        },
      ]);
      const findOne = vi.spyOn(Page, 'findOne').mockImplementation(() => {
        throw new Error('page read timed out');
      });
      onTestFinished(() => findOne.mockRestore());

      expect(await readBacklinksIndexState()).toEqual({
        coverage: 'all',
        coveredSince: null,
        hasSkippedPages: true,
      });
    });

    const revA = new Types.ObjectId();
    const revB = new Types.ObjectId();
    const revC = new Types.ObjectId();

    it.each<[string, boolean, () => Promise<EntryFixture[]>]>([
      [
        'a page unchanged since its skip',
        true,
        async () => [
          { pageId: await insertPage({ revision: revA }), revisionId: revA },
        ],
      ],
      [
        'a page without a revision, still without one',
        true,
        async () => [{ pageId: await insertPage({}), revisionId: null }],
      ],
      [
        'a page whose body was saved since its skip',
        false,
        async () => [
          { pageId: await insertPage({ revision: revB }), revisionId: revA },
        ],
      ],
      [
        'a page without a revision that got one',
        false,
        async () => [
          { pageId: await insertPage({ revision: revA }), revisionId: null },
        ],
      ],
      [
        'a page trashed since its skip',
        false,
        async () => [
          {
            pageId: await insertPage({ revision: revA, status: 'deleted' }),
            revisionId: revA,
          },
        ],
      ],
      [
        'a page emptied since its skip',
        false,
        async () => [
          {
            pageId: await insertPage({ revision: revA, isEmpty: true }),
            revisionId: revA,
          },
        ],
      ],
      [
        'a page deleted since its skip',
        false,
        async () => [{ pageId: new Types.ObjectId(), revisionId: revA }],
      ],
      // Each page's current revision is another entry's, so only a match of each id with its
      // own entry's revision tells that both are done.
      [
        'two saved pages, each now at the revision of the other entry',
        false,
        async () => [
          { pageId: await insertPage({ revision: revB }), revisionId: revA },
          { pageId: await insertPage({ revision: revC }), revisionId: revB },
        ],
      ],
      [
        'done entries and one not done',
        true,
        async () => [
          { pageId: await insertPage({ revision: revB }), revisionId: revA },
          { pageId: new Types.ObjectId(), revisionId: revA },
          { pageId: await insertPage({ revision: revC }), revisionId: revC },
        ],
      ],
    ])('with %s is %s, as the done rule decides', async (_case, expected, arrange) => {
      const entries = await arrange();
      await storeEntries(entries);

      const state = await readBacklinksIndexState();

      expect(state.hasSkippedPages).toBe(expected);
      expect(await anyNotDoneByTheDoneRule(entries)).toBe(expected);
    });
  });
});
