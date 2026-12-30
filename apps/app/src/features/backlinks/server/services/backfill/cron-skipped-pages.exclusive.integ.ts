import mongoose, { Types } from 'mongoose';

import { prisma } from '~/utils/prisma';

import {
  createCron,
  DEFAULT_PACING,
  type EntryFact,
  FORCE_CHECKPOINT_MS,
  mintIds,
  patchJob,
  readEntryFacts,
  readJob,
  readRows,
  registerCronFixtureHooks,
  requestRun,
  resetJobAndRows,
  revisionOf,
  seedPage,
  sourcesWithRows,
  storeEntries,
} from './cron.test-kit';

// Exclusive project: the walk scans the whole `pages` collection, so each test empties it.

const mocks = vi.hoisted(() => ({
  failingPaths: new Set<string>(),
  parsedPaths: [] as string[],
  /** A parse that never returns until released, as one the process goes down in. */
  hangingPaths: new Map<
    string,
    { readonly reached: () => void; readonly hang: Promise<string[]> }
  >(),
}));
vi.mock('../extract-internal-link-paths', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../extract-internal-link-paths')>();
  return {
    extractInternalLinkPaths: (
      markdown: string,
      pagePath: string,
      siteUrl?: string,
    ): Promise<string[]> => {
      mocks.parsedPaths.push(pagePath);
      const hanging = mocks.hangingPaths.get(pagePath);
      if (hanging != null) {
        hanging.reached();
        return hanging.hang;
      }
      if (mocks.failingPaths.has(pagePath)) {
        return Promise.reject(new Error('extraction failed'));
      }
      return actual.extractInternalLinkPaths(markdown, pagePath, siteUrl);
    },
  };
});

registerCronFixtureHooks();

beforeEach(() => {
  mocks.failingPaths.clear();
  mocks.parsedPaths.length = 0;
  mocks.hangingPaths.clear();
});

/** A 1 KiB cap, so a 2 KiB body is over it. */
const CAPPED = { ...DEFAULT_PACING, maxBodyKiB: 1 };
const SMALL_BODY = '[target](/skip/target)';
const LARGE_BODY = `[target](/skip/target)\n\n${'a'.repeat(2048)}`;

const runOnce = (pacing = CAPPED) =>
  createCron({ pacing }).cron.runPendingJob();

const factOf = async (
  pageId: Types.ObjectId,
  reason: 'over_cap' | 'failed',
): Promise<EntryFact> => ({
  pageId: pageId.toString(),
  revisionId: await revisionOf(pageId),
  reason,
});

const byPageId = (a: EntryFact, b: EntryFact) => (a.pageId < b.pageId ? -1 : 1);

/** A new revision, as a save makes. */
const saveNewBody = async (pageId: Types.ObjectId, body: string) => {
  const revision = await prisma.revisions.create({
    data: { pageId: pageId.toString(), body },
  });
  await mongoose.connection.collection('pages').updateOne(
    { _id: pageId },
    {
      $set: {
        revision: new Types.ObjectId(revision.id),
        updatedAt: new Date(),
      },
    },
  );
};

const pathOf = (i: number) => `/skip/many/${i}`;

/** Many pages with a body each, inserted raw: far faster than seeding them one by one. */
const insertPages = async (count: number, body: string) => {
  const ids = mintIds(count);
  const revisionIds = mintIds(count);
  await mongoose.connection.collection('revisions').insertMany(
    ids.map((pageId, i) => ({
      _id: revisionIds[i],
      pageId,
      body,
      format: 'markdown',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    })),
  );
  await mongoose.connection.collection('pages').insertMany(
    ids.map((_id, i) => ({
      _id,
      path: pathOf(i),
      grant: 1,
      status: 'published',
      isEmpty: false,
      revision: revisionIds[i],
      updatedAt: new Date('2026-01-15T00:00:00Z'),
    })),
  );
  return { ids, revisionIds };
};

const skippedAtOf = async (pageId: Types.ObjectId) =>
  (await readJob())?.skippedPageEntries
    .find((entry) => entry.pageId === pageId.toString())
    ?.skippedAt.getTime();

describe('skipped page entries (integration)', () => {
  it('records one entry per page a run skips, with its reason and revision, and removes it once a run indexes the page', async () => {
    const [ok, large, failing] = mintIds(3);
    await seedPage({ id: ok, path: '/skip/ok', body: SMALL_BODY });
    await seedPage({ id: large, path: '/skip/large', body: LARGE_BODY });
    await seedPage({ id: failing, path: '/skip/failing', body: SMALL_BODY });
    mocks.failingPaths.add('/skip/failing');
    await requestRun({ kind: 'all' });

    await runOnce();

    expect(await readEntryFacts()).toEqual(
      [await factOf(large, 'over_cap'), await factOf(failing, 'failed')].sort(
        byPageId,
      ),
    );
    expect(await readJob()).toMatchObject({
      status: 'complete',
      skippedPages: 2,
    });

    // A later date run that indexes both pages removes their entries.
    mocks.failingPaths.clear();
    await patchJob({ coverage: 'none' });
    await requestRun({ kind: 'all' });
    await runOnce(DEFAULT_PACING);

    expect(await readEntryFacts()).toEqual([]);
  });

  it('records into a job document written before the entries existed', async () => {
    const [failing] = mintIds(1);
    await seedPage({ id: failing, path: '/skip/failing', body: SMALL_BODY });
    mocks.failingPaths.add('/skip/failing');
    await prisma.$runCommandRaw({
      update: 'pagelinkbackfilljobs',
      updates: [{ q: {}, u: { $unset: { skippedPageEntries: '' } } }],
    });
    await requestRun({ kind: 'all' });

    await runOnce();

    expect(await readJob()).toMatchObject({
      status: 'complete',
      lastError: null,
    });
    expect(await readEntryFacts()).toEqual([await factOf(failing, 'failed')]);
  });
});

describe('a run over skipped pages (integration)', () => {
  /** A date run over every page, skipping the large ones and the ones in `failingPaths`. */
  const recordSkips = async () => {
    await requestRun({ kind: 'all' });
    await runOnce();
    expect((await readEntryFacts()).length).toBeGreaterThan(0);
  };

  it('without the opt-in indexes every failed page and removes its entry, leaving the over_cap entries unparsed and the coverage unchanged', async () => {
    const [ok, large, failing1, failing2] = mintIds(4);
    await seedPage({ id: ok, path: '/skip/ok', body: SMALL_BODY });
    await seedPage({ id: large, path: '/skip/large', body: LARGE_BODY });
    await seedPage({ id: failing1, path: '/skip/f1', body: SMALL_BODY });
    await seedPage({ id: failing2, path: '/skip/f2', body: SMALL_BODY });
    mocks.failingPaths.add('/skip/f1').add('/skip/f2');
    await recordSkips();
    const before = await readJob();
    const largeSkippedAt = await skippedAtOf(large);
    mocks.failingPaths.clear();
    mocks.parsedPaths.length = 0;
    await prisma.pagelinks.deleteMany({});

    await requestRun({ kind: 'skipped', ignoreSizeCap: false });
    await runOnce();

    expect(mocks.parsedPaths.sort()).toEqual(['/skip/f1', '/skip/f2']);
    expect(await sourcesWithRows()).toEqual(
      [failing1, failing2].map(String).sort(),
    );
    expect(await readEntryFacts()).toEqual([await factOf(large, 'over_cap')]);
    expect(await skippedAtOf(large)).toBe(largeSkippedAt);
    expect(await readJob()).toMatchObject({
      status: 'complete',
      runTotal: 2,
      processed: 2,
      skippedPages: 0,
      coverage: 'all',
      coveredSince: null,
      completedAt: before?.completedAt,
    });
  });

  it('ends with an event carrying the coverage it left at none', async () => {
    const [failing] = mintIds(1);
    await seedPage({ id: failing, path: '/skip/failing', body: SMALL_BODY });
    mocks.failingPaths.add('/skip/failing');
    await recordSkips();
    mocks.failingPaths.clear();
    await patchJob({ coverage: 'none', completedAt: null });
    await requestRun({ kind: 'skipped', ignoreSizeCap: false });
    const { cron, emitted } = createCron({ pacing: CAPPED });

    await cron.runPendingJob();

    expect(emitted.at(-1)).toEqual({
      status: 'complete',
      processed: 1,
      runTotal: 1,
      skippedPages: 0,
      coverage: 'none',
      coveredSince: null,
      completedAt: null,
    });
  });

  it('with the opt-in indexes at most the 100 oldest over_cap pages, by skip time, and a second run takes the rest', async () => {
    const count = 103;
    const { ids, revisionIds } = await insertPages(count, LARGE_BODY);
    // Skip order runs against page id order: the oldest skips are the highest ids.
    await storeEntries(
      ids.map((pageId, i) => ({
        pageId: pageId.toString(),
        revisionId: revisionIds[i].toString(),
        reason: 'over_cap',
        skippedAt: new Date(Date.UTC(2026, 0, 1, 0, count - i)),
      })),
    );
    const oldest100 = ids.slice(count - 100);
    const newest3 = ids.slice(0, count - 100);

    await requestRun({ kind: 'skipped', ignoreSizeCap: true });
    await runOnce();

    expect(await sourcesWithRows()).toEqual(oldest100.map(String).sort());
    expect((await readEntryFacts()).map((e) => e.pageId)).toEqual(
      newest3.map(String),
    );
    expect(await readJob()).toMatchObject({
      status: 'complete',
      runTotal: 100,
      processed: 100,
    });

    await requestRun({ kind: 'skipped', ignoreSizeCap: true });
    await runOnce();

    expect(await sourcesWithRows()).toEqual(ids.map(String).sort());
    expect(await readEntryFacts()).toEqual([]);
    expect(await readJob()).toMatchObject({ runTotal: 3, processed: 3 });
  });

  it('with the opt-in tries an over_cap page once, and records it as failed when that attempt fails', async () => {
    const [large] = mintIds(1);
    await seedPage({ id: large, path: '/skip/large', body: LARGE_BODY });
    await recordSkips();
    mocks.failingPaths.add('/skip/large');
    mocks.parsedPaths.length = 0;

    await requestRun({ kind: 'skipped', ignoreSizeCap: true });
    await runOnce();

    expect(mocks.parsedPaths).toEqual(['/skip/large']);
    expect(await readEntryFacts()).toEqual([await factOf(large, 'failed')]);
    expect(await readJob()).toMatchObject({
      status: 'complete',
      runTotal: 1,
      processed: 1,
      skippedPages: 1,
    });
  });

  it('drops without parsing a page saved, trashed or deleted after its skip, and keeps the entry of a page only renamed', async () => {
    const [saved, trashed, deleted, renamedFailed, renamedLarge] = mintIds(5);
    await seedPage({ id: saved, path: '/skip/saved', body: SMALL_BODY });
    await seedPage({ id: trashed, path: '/skip/trashed', body: SMALL_BODY });
    await seedPage({ id: deleted, path: '/skip/deleted', body: SMALL_BODY });
    await seedPage({
      id: renamedFailed,
      path: '/skip/renamed',
      body: SMALL_BODY,
    });
    await seedPage({ id: renamedLarge, path: '/skip/large', body: LARGE_BODY });
    mocks.failingPaths
      .add('/skip/saved')
      .add('/skip/trashed')
      .add('/skip/deleted')
      .add('/skip/renamed');
    await recordSkips();
    mocks.failingPaths.clear();
    mocks.parsedPaths.length = 0;
    await prisma.pagelinks.deleteMany({});

    await saveNewBody(saved, SMALL_BODY);
    const pages = mongoose.connection.collection('pages');
    await pages.updateOne(
      { _id: trashed },
      { $set: { status: 'deleted', path: '/trash/skip/trashed' } },
    );
    await pages.deleteOne({ _id: deleted });
    // A rename with `updateMetadata` bumps `updatedAt` and keeps the revision.
    await pages.updateOne(
      { _id: renamedFailed },
      { $set: { path: '/skip/renamed-2', updatedAt: new Date() } },
    );
    await pages.updateOne(
      { _id: renamedLarge },
      { $set: { path: '/skip/large-2', updatedAt: new Date() } },
    );

    await requestRun({ kind: 'skipped', ignoreSizeCap: false });
    await runOnce();

    expect(mocks.parsedPaths).toEqual(['/skip/renamed-2']);
    expect(await readEntryFacts()).toEqual([
      await factOf(renamedLarge, 'over_cap'),
    ]);
    expect(await readJob()).toMatchObject({ status: 'complete', runTotal: 1 });
  });

  it('with every entry done, parses nothing, empties the entries and leaves the coverage unchanged', async () => {
    const [saved, deleted] = mintIds(2);
    await seedPage({ id: saved, path: '/skip/saved', body: SMALL_BODY });
    await storeEntries([
      {
        // Skipped at another revision: its body was saved since.
        pageId: saved.toString(),
        revisionId: new Types.ObjectId().toString(),
        reason: 'over_cap',
        skippedAt: new Date('2026-01-01T00:00:00Z'),
      },
      {
        pageId: deleted.toString(),
        revisionId: new Types.ObjectId().toString(),
        reason: 'failed',
        skippedAt: new Date('2026-01-01T00:01:00Z'),
      },
    ]);
    await patchJob({
      coverage: 'all',
      completedAt: { $date: '2026-01-10T00:00:00.000Z' },
    });

    await requestRun({ kind: 'skipped', ignoreSizeCap: true });
    await runOnce();

    expect(mocks.parsedPaths).toEqual([]);
    expect(await readEntryFacts()).toEqual([]);
    expect(await readJob()).toMatchObject({
      status: 'complete',
      runTotal: 0,
      processed: 0,
      coverage: 'all',
      coveredSince: null,
      completedAt: new Date('2026-01-10T00:00:00.000Z'),
    });
  });

  // The walk reads a batch's revisions when it fetches the batch, so this covers a save made
  // before the page's batch is read; the save lands in a page of the second batch.
  it('drops without parsing a page whose body is saved during the run before the walk reads its batch', async () => {
    const count = 101;
    const { ids, revisionIds } = await insertPages(count, SMALL_BODY);
    await storeEntries(
      ids.map((pageId, i) => ({
        pageId: pageId.toString(),
        revisionId: revisionIds[i].toString(),
        reason: 'failed',
        skippedAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
      })),
    );
    const savedDuringRun = ids[count - 1];
    await requestRun({ kind: 'skipped', ignoreSizeCap: false });
    const { cron } = createCron({
      pacing: CAPPED,
      onSleep: async ({ sleeps }) => {
        if (sleeps === 1) await saveNewBody(savedDuringRun, SMALL_BODY);
      },
    });

    await cron.runPendingJob();

    expect(mocks.parsedPaths).toHaveLength(count - 1);
    expect(mocks.parsedPaths).not.toContain(pathOf(count - 1));
    expect(await readEntryFacts()).toEqual([]);
    expect(await readJob()).toMatchObject({
      status: 'complete',
      runTotal: count,
      processed: count,
      skippedPages: 0,
    });
  });

  it('records a page that fails again with a new skippedAt, after the run started, and a resume does not retry it', async () => {
    const [again, next] = mintIds(2);
    await seedPage({ id: again, path: '/skip/again', body: SMALL_BODY });
    await seedPage({ id: next, path: '/skip/next', body: SMALL_BODY });
    mocks.failingPaths.add('/skip/again').add('/skip/next');
    await recordSkips();
    const firstSkippedAt = await skippedAtOf(again);
    mocks.failingPaths.delete('/skip/next');
    mocks.parsedPaths.length = 0;
    await requestRun({ kind: 'skipped', ignoreSizeCap: false });
    const { cron } = createCron({
      pacing: CAPPED,
      onSleep: async ({ sleeps, advance }) => {
        if (sleeps === 1) {
          await patchJob({ stopRequested: true });
          advance(FORCE_CHECKPOINT_MS);
        }
      },
    });

    await cron.runPendingJob();

    const stopped = await readJob();
    expect(stopped).toMatchObject({ status: 'stopped', processed: 1 });
    const againSkippedAt = await skippedAtOf(again);
    expect(againSkippedAt).toBeGreaterThan(firstSkippedAt ?? Number.NaN);
    expect(againSkippedAt).toBeGreaterThan(
      stopped?.skippedRunStartedAt?.getTime() ?? Number.NaN,
    );
    expect(mocks.parsedPaths.filter((p) => p === '/skip/again')).toHaveLength(
      5,
    );

    mocks.parsedPaths.length = 0;
    await patchJob({ status: 'requested' });
    await runOnce();

    expect(mocks.parsedPaths).toEqual(['/skip/next']);
    expect(await readEntryFacts()).toEqual([await factOf(again, 'failed')]);
    expect(await readJob()).toMatchObject({
      status: 'complete',
      runTotal: 2,
      processed: 2,
      skippedPages: 1,
    });
  });

  describe('interrupted and resumed', () => {
    /**
     * The rest after the last page: one rest for the first page, four backoffs and a rest for the
     * second, and one rest each for the last two.
     */
    const LAST_PAGE_REST = 8;
    const SECOND_PAGE_REST = 6;

    /**
     * Four entries walked in this order: a failed page that now indexes, one that fails again,
     * an over_cap page the opt-in indexes, and another failed page that now indexes.
     */
    const seedAndRecord = async (ids: Types.ObjectId[]) => {
      const [fixed1, stillFailing, large, fixed2] = ids;
      await seedPage({ id: fixed1, path: '/skip/fixed1', body: SMALL_BODY });
      await seedPage({
        id: stillFailing,
        path: '/skip/failing',
        body: SMALL_BODY,
      });
      await seedPage({ id: large, path: '/skip/large', body: LARGE_BODY });
      await seedPage({ id: fixed2, path: '/skip/fixed2', body: SMALL_BODY });
      mocks.failingPaths
        .add('/skip/fixed1')
        .add('/skip/failing')
        .add('/skip/fixed2');
    };
    const recordEntries = async () => {
      mocks.failingPaths
        .add('/skip/fixed1')
        .add('/skip/failing')
        .add('/skip/fixed2');
      await recordSkips();
      expect(await readEntryFacts()).toHaveLength(4);
      await prisma.pagelinks.deleteMany({});
      mocks.failingPaths.delete('/skip/fixed1');
      mocks.failingPaths.delete('/skip/fixed2');
      await requestRun({ kind: 'skipped', ignoreSizeCap: true });
    };

    const uninterrupted = async () => {
      await recordEntries();
      await runOnce();
      const result = {
        entries: await readEntryFacts(),
        rows: await readRows(),
        job: await readJob(),
      };
      expect(result.entries).toHaveLength(1);
      expect(result.rows.length).toBeGreaterThan(0);
      await resetJobAndRows();
      return result;
    };

    const expectSameAs = async (
      baseline: Awaited<ReturnType<typeof uninterrupted>>,
    ) => {
      expect(await readEntryFacts()).toEqual(baseline.entries);
      expect(await readRows()).toEqual(baseline.rows);
      expect(await readJob()).toMatchObject({
        status: 'complete',
        runTotal: baseline.job?.runTotal,
        coverage: 'all',
      });
    };

    it('by a Stop resumes over the same work set and leaves the same entries', async () => {
      await seedAndRecord(mintIds(4));
      const baseline = await uninterrupted();
      await recordEntries();

      await createCron({
        pacing: CAPPED,
        onSleep: async ({ sleeps, advance }) => {
          // A backoff of the page that fails again: the run stops once that page is done.
          if (sleeps === 2) {
            await patchJob({ stopRequested: true });
            advance(FORCE_CHECKPOINT_MS);
          }
        },
      }).cron.runPendingJob();
      expect(await readJob()).toMatchObject({
        status: 'stopped',
        processed: 2,
      });
      await patchJob({ status: 'requested' });
      await runOnce();

      await expectSameAs(baseline);
    });

    it('by a failure resumes over the same work set on the retry and leaves the same entries', async () => {
      await seedAndRecord(mintIds(4));
      const baseline = await uninterrupted();
      await recordEntries();

      await createCron({
        pacing: CAPPED,
        onSleep: ({ sleeps, advance }) => {
          // The over_cap page is saved by the checkpoint right after its parse, so the last page
          // is walked but not saved when the database goes down.
          if (sleeps === 1) advance(FORCE_CHECKPOINT_MS);
          if (sleeps === LAST_PAGE_REST) throw new Error('database down');
        },
      }).cron.runPendingJob();
      expect(await readJob()).toMatchObject({
        status: 'failed',
        processed: 3,
      });
      await patchJob({ retryAt: { $date: '2000-01-01T00:00:00Z' } });
      await runOnce();

      await expectSameAs(baseline);
    });

    it('by a crash is taken over over the same work set and leaves the same entries', async () => {
      await seedAndRecord(mintIds(4));
      const baseline = await uninterrupted();
      await recordEntries();
      const killed = Promise.withResolvers<void>();
      const hang = Promise.withResolvers<void>();
      const first = createCron({
        pacing: CAPPED,
        onSleep: ({ sleeps, advance }) => {
          if (sleeps === 1) advance(FORCE_CHECKPOINT_MS);
          if (sleeps === LAST_PAGE_REST) {
            killed.resolve();
            return hang.promise;
          }
        },
      });

      const firstRun = first.cron.runPendingJob();
      try {
        await killed.promise;
        expect(await readJob()).toMatchObject({
          status: 'running',
          processed: 3,
        });
        await patchJob({ leaseExpiresAt: { $date: '2000-01-01T00:00:00Z' } });
        await runOnce();

        await expectSameAs(baseline);
      } finally {
        hang.reject(new Error('the killed run is released'));
        await firstRun;
      }
      await expectSameAs(baseline);
    });

    it('by a Stop pending when an over_cap page is reached stops before parsing it, and the resume parses it', async () => {
      const ids = mintIds(4);
      const large = ids[2];
      await seedAndRecord(ids);
      const baseline = await uninterrupted();
      await recordEntries();
      const recordedAt = await skippedAtOf(large);
      mocks.parsedPaths.length = 0;

      await createCron({
        pacing: CAPPED,
        onSleep: async ({ sleeps, advance }) => {
          if (sleeps === 1) advance(FORCE_CHECKPOINT_MS);
          // The rest after the second page, which the checkpoint before it has saved.
          if (sleeps === SECOND_PAGE_REST) {
            await patchJob({ stopRequested: true });
          }
        },
      }).cron.runPendingJob();

      expect(await readJob()).toMatchObject({
        status: 'stopped',
        processed: 2,
      });
      expect(mocks.parsedPaths).not.toContain('/skip/large');
      expect(await skippedAtOf(large)).toBe(recordedAt);

      mocks.parsedPaths.length = 0;
      await patchJob({ status: 'requested' });
      await runOnce();

      expect(mocks.parsedPaths).toEqual(['/skip/large', '/skip/fixed2']);
      await expectSameAs(baseline);
    });

    it('by a crash during the parse of an over_cap page is taken over without parsing that page again', async () => {
      const ids = mintIds(4);
      const [, stillFailing, large] = ids;
      await seedAndRecord(ids);
      await recordEntries();
      const parsing = Promise.withResolvers<void>();
      const hang = Promise.withResolvers<string[]>();
      mocks.hangingPaths.set('/skip/large', {
        reached: parsing.resolve,
        hang: hang.promise,
      });
      const first = createCron({
        pacing: CAPPED,
        onSleep: ({ sleeps, advance }) => {
          if (sleeps === 1) advance(FORCE_CHECKPOINT_MS);
        },
      });
      const expectedEntries = async () =>
        [
          await factOf(stillFailing, 'failed'),
          await factOf(large, 'over_cap'),
        ].sort(byPageId);

      const firstRun = first.cron.runPendingJob();
      try {
        await parsing.promise;
        expect(await readJob()).toMatchObject({
          status: 'running',
          processed: 2,
        });
        mocks.hangingPaths.clear();
        mocks.parsedPaths.length = 0;
        await patchJob({ leaseExpiresAt: { $date: '2000-01-01T00:00:00Z' } });
        await runOnce();

        expect(mocks.parsedPaths).toEqual(['/skip/fixed2']);
        expect(await readEntryFacts()).toEqual(await expectedEntries());
        expect(await readJob()).toMatchObject({
          status: 'complete',
          runTotal: 4,
          processed: 3,
        });
      } finally {
        hang.reject(new Error('the killed run is released'));
        await firstRun;
      }
      expect(await readEntryFacts()).toEqual(await expectedEntries());
    });
  });
});
