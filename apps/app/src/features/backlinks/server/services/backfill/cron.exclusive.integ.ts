import mongoose, { Types } from 'mongoose';

import { prisma } from '~/utils/prisma';

import { BACKFILL_RETRY_DELAYS_MS } from '../../../interfaces/page-link-backfill';
import { handlePageUpsertById } from '../page-link-service-handlers';
import {
  createCron,
  DEFAULT_PACING,
  FORCE_CHECKPOINT_MS,
  mintIds,
  patchJob,
  readJob,
  readRows,
  registerCronFixtureHooks,
  requestRun,
  type Scope,
  SITE_URL,
  seedPage,
  sourcesWithRows,
  trackArmedCron,
} from './cron.test-kit';

// Exclusive project: the walk scans the whole `pages` collection, so each test empties it.

const mocks = vi.hoisted(() => ({ extractionsOfFailingBody: 0 }));
vi.mock('../extract-internal-link-paths', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../extract-internal-link-paths')>();
  return {
    extractInternalLinkPaths: (
      markdown: string,
      pagePath: string,
      siteUrl?: string,
    ): Promise<string[]> => {
      if (markdown.includes('FAIL-EVERY-TIME')) {
        mocks.extractionsOfFailingBody += 1;
        return Promise.reject(new Error('extraction failed'));
      }
      return actual.extractInternalLinkPaths(markdown, pagePath, siteUrl);
    },
  };
});

registerCronFixtureHooks();

beforeEach(() => {
  mocks.extractionsOfFailingBody = 0;
});

// --- tests -----------------------------------------------------------------

describe('PageLinkBackfillCron (integration)', () => {
  it('does nothing when no request is pending', async () => {
    await seedPage({ path: '/idle/a', body: '[b](/idle/b)' });
    const { cron, emitted } = createCron();

    await cron.runPendingJob();

    expect(await readJob()).toMatchObject({
      status: 'idle',
      claimedBy: null,
    });
    expect(await readRows()).toEqual([]);
    expect(emitted).toEqual([]);
  });

  describe('rows', () => {
    const seedLinkedWiki = async () => {
      const [a, b, c, d, e, t] = mintIds(6);
      const ghost = new Types.ObjectId();
      await seedPage({
        id: a,
        path: '/eq/a',
        body: [
          '[b](/eq/b)',
          `[c by permalink](/${c})`,
          `[d by absolute url](${SITE_URL}/eq/d)`,
          '[missing](/eq/missing)',
          '[external](https://other.example/eq/b)',
          `[ghost permalink](/${ghost})`,
          `[self by permalink](/${a})`,
          '[empty page by path](/eq/e)',
          `[empty page by permalink](/${e})`,
          '[trashed page by path](/trash/eq/t)',
        ].join('\n\n'),
      });
      await seedPage({ id: b, path: '/eq/b', body: `[a](/${a})` });
      await seedPage({ id: c, path: '/eq/c', body: '[b](/eq/b)' });
      await seedPage({ id: d, path: '/eq/d', body: 'no links' });
      await seedPage({ id: e, path: '/eq/e', isEmpty: true });
      await seedPage({
        id: t,
        path: '/trash/eq/t',
        body: '[a](/eq/a)',
        status: 'deleted',
      });
      return { a, b, c, d, e, t };
    };

    // No redirects are seeded: the backfill deliberately does not follow them (design.md).
    it('equal the rows the live save path writes for the same pages, with no redirects involved', async () => {
      const ids = await seedLinkedWiki();
      for (const id of Object.values(ids)) {
        // biome-ignore lint/performance/noAwaitInLoops: the live drain runs pages one at a time too
        await handlePageUpsertById(id.toString(), SITE_URL);
      }
      const liveRows = await readRows();
      await prisma.pagelinks.deleteMany({});
      await requestRun({ kind: 'all' });

      await createCron().cron.runPendingJob();

      const backfilledRows = await readRows();
      expect(backfilledRows).toEqual(liveRows);
      // Guard the comparison: both kinds of same-wiki link are in it, resolved.
      expect(backfilledRows).toEqual(
        expect.arrayContaining([
          {
            fromPageId: ids.a.toString(),
            toPath: `/${ids.c}`,
            toPageId: ids.c.toString(),
          },
          {
            fromPageId: ids.a.toString(),
            toPath: '/eq/d',
            toPageId: ids.d.toString(),
          },
          {
            fromPageId: ids.a.toString(),
            toPath: `/${ids.e}`,
            toPageId: ids.e.toString(),
          },
        ]),
      );
      expect(await readJob()).toMatchObject({
        status: 'complete',
        coverage: 'all',
        claimedBy: null,
        // a, b, c, d: the empty and the trashed page are not in the walk.
        runTotal: 4,
        processed: 4,
        skippedPages: 0,
      });
    });

    it('are not duplicated by a second full run', async () => {
      await seedLinkedWiki();
      await requestRun({ kind: 'all' });
      await createCron().cron.runPendingJob();
      const firstRows = await readRows();

      await patchJob({ coverage: 'none' });
      await requestRun({ kind: 'all' });
      await createCron().cron.runPendingJob();

      expect(await readRows()).toEqual(firstRows);
    });
  });

  describe('stop, resume and claim fencing', () => {
    const seedChain = async (count: number): Promise<Types.ObjectId[]> => {
      const ids = mintIds(count);
      for (const [i, id] of ids.entries()) {
        // biome-ignore lint/performance/noAwaitInLoops: fixtures in `_id` order
        await seedPage({
          id,
          path: `/chain/${i}`,
          body: `[next](/chain/${i + 1})`,
        });
      }
      return ids;
    };

    it('stops at the checkpoint after a stop request, then resumes from the marker to completion', async () => {
      const ids = await seedChain(5);
      await requestRun({ kind: 'all' });
      const first = createCron({
        onSleep: async ({ sleeps, advance }) => {
          if (sleeps === 2) {
            await patchJob({ stopRequested: true });
            advance(FORCE_CHECKPOINT_MS);
          }
        },
      });

      await first.cron.runPendingJob();

      expect(await readJob()).toMatchObject({
        status: 'stopped',
        stopRequested: false,
        claimedBy: null,
        leaseExpiresAt: null,
        progressMarker: ids[2].toString(),
        processed: 3,
        runTotal: 5,
      });
      expect(await sourcesWithRows()).toEqual(
        ids.slice(0, 3).map(String).sort(),
      );
      expect(first.emitted.at(-1)).toMatchObject({
        status: 'stopped',
        processed: 3,
        runTotal: 5,
      });

      // Resume: back to `requested`, run fields kept.
      await patchJob({ status: 'requested' });
      const second = createCron();
      await second.cron.runPendingJob();

      expect(await readJob()).toMatchObject({
        status: 'complete',
        processed: 5,
        runTotal: 5,
        coverage: 'all',
      });
      expect(await sourcesWithRows()).toEqual(ids.map(String).sort());
      expect(await prisma.pagelinks.count()).toBe(5);
    });

    it('stops without writing once another instance has taken the claim over', async () => {
      const ids = await seedChain(5);
      await requestRun({ kind: 'all' });
      const { cron, emitted } = createCron({
        onSleep: async ({ sleeps, advance }) => {
          if (sleeps === 2) {
            await patchJob({ claimedBy: 'other-instance' });
            advance(FORCE_CHECKPOINT_MS);
          }
        },
      });

      await cron.runPendingJob();

      expect(await readJob()).toMatchObject({
        status: 'running',
        claimedBy: 'other-instance',
        lastError: null,
        progressMarker: null,
        processed: 0,
      });
      // The page that ran into the refused checkpoint is the last one walked.
      expect(await sourcesWithRows()).toEqual(
        ids.slice(0, 3).map(String).sort(),
      );
      expect(emitted.map((e) => e.status)).not.toContain('complete');
    });

    it('stops and recreates the job document idle when it is gone at a checkpoint', async () => {
      await seedChain(4);
      await requestRun({ kind: 'all' });
      const { cron } = createCron({
        onSleep: async ({ sleeps, advance }) => {
          if (sleeps === 1) {
            await prisma.pagelinkbackfilljobs.deleteMany({});
            advance(FORCE_CHECKPOINT_MS);
          }
        },
      });

      await cron.runPendingJob();

      expect(await prisma.pagelinkbackfilljobs.count()).toBe(1);
      expect(await readJob()).toMatchObject({
        status: 'idle',
        coverage: 'none',
        claimedBy: null,
      });
      expect(await sourcesWithRows()).toHaveLength(2);
    });

    it('starts no second loop while one is running in this process', async () => {
      await seedChain(3);
      await requestRun({ kind: 'all' });
      let ownerBefore: string | null | undefined;
      let ownerAfter: string | null | undefined;
      const { cron } = createCron({
        onSleep: async ({ sleeps }) => {
          if (sleeps !== 1) return;
          // Make the job claimable again, as a tick falling due mid-run would find it once the
          // lease has lapsed; only the in-process guard keeps the tick out.
          await patchJob({ leaseExpiresAt: { $date: '2000-01-01T00:00:00Z' } });
          ownerBefore = (await readJob())?.claimedBy;
          await cron.runPendingJob();
          ownerAfter = (await readJob())?.claimedBy;
        },
      });

      await cron.runPendingJob();

      expect(ownerBefore).toEqual(expect.any(String));
      expect(ownerAfter).toBe(ownerBefore);
      expect(await readJob()).toMatchObject({
        status: 'complete',
        processed: 3,
      });
    });
  });

  it('emits processed of runTotal on the admin channel at each checkpoint and at the end', async () => {
    for (const i of [0, 1, 2]) {
      // biome-ignore lint/performance/noAwaitInLoops: fixtures in `_id` order
      await seedPage({ path: `/progress/${i}`, body: 'no links' });
    }
    await requestRun({ kind: 'all' });
    const { cron, emitted } = createCron({
      onSleep: ({ advance }) => advance(FORCE_CHECKPOINT_MS),
    });

    await cron.runPendingJob();

    expect(emitted).toEqual([
      { status: 'running', processed: 0, runTotal: 3, skippedPages: 0 },
      // The first page ends before any time has passed, so its checkpoint waits for the second.
      { status: 'running', processed: 2, runTotal: 3, skippedPages: 0 },
      { status: 'running', processed: 3, runTotal: 3, skippedPages: 0 },
      {
        status: 'complete',
        processed: 3,
        runTotal: 3,
        skippedPages: 0,
        coverage: 'all',
        coveredSince: null,
        completedAt: (await readJob())?.completedAt?.toISOString(),
      },
    ]);
  });

  it('checkpoints after every 100 pages, before the checkpoint interval has passed', async () => {
    const ids = mintIds(101);
    // Raw inserts: a hundred bodiless pages are enough, and far faster to seed one by one.
    await mongoose.connection.collection('pages').insertMany(
      ids.map((_id, i) => ({
        _id,
        path: `/many/${i}`,
        grant: 1,
        status: 'published',
        isEmpty: false,
        updatedAt: new Date('2026-01-15T00:00:00Z'),
      })),
    );
    await requestRun({ kind: 'all' });
    const savedAfterPage = new Map<
      number,
      { processed?: number; marker?: string | null }
    >();
    const { cron } = createCron({
      onSleep: async ({ sleeps }) => {
        if (sleeps !== 99 && sleeps !== 100) return;
        const job = await readJob();
        savedAfterPage.set(sleeps, {
          processed: job?.processed,
          marker: job?.progressMarker,
        });
      },
    });

    await cron.runPendingJob();

    // Nothing saved through page 99: the interval has not passed (the virtual rests add ~0.1 s).
    expect(savedAfterPage.get(99)).toEqual({ processed: 0, marker: null });
    expect(savedAfterPage.get(100)).toEqual({
      processed: 100,
      marker: ids[99].toString(),
    });
    expect(await readJob()).toMatchObject({
      status: 'complete',
      processed: 101,
    });
  });

  it('never starts pages faster than backfillMaxPagesPerSecond, however cheap they are', async () => {
    for (const i of Array.from({ length: 8 }, (_, n) => n)) {
      // biome-ignore lint/performance/noAwaitInLoops: fixtures in `_id` order
      await seedPage({ path: `/tiny/${i}`, body: 'x' });
    }
    await requestRun({ kind: 'all' });
    const pacing = { ...DEFAULT_PACING, maxPagesPerSecond: 20 };
    const pageStarts: number[] = [];
    const { cron, now } = createCron({
      pacing,
      onSleep: () => {
        pageStarts.push(now());
      },
    });

    await cron.runPendingJob();

    expect(pageStarts).toHaveLength(8);
    const gaps = pageStarts.slice(1).map((t, i) => t - pageStarts[i]);
    for (const gap of gaps) {
      // Less a float rounding margin: the gap and the rest are sums of the same clock readings.
      expect(gap).toBeGreaterThanOrEqual(
        1000 / pacing.maxPagesPerSecond - 1e-6,
      );
    }
  });

  describe('scope', () => {
    const MONTHS = [1, 2, 3, 4, 5, 6].map(
      (m) => new Date(`2026-0${m}-01T00:00:00Z`),
    );

    /** One page per month, oldest first by `updatedAt` but minted newest first by `_id`. */
    const seedMonthly = async (): Promise<Map<number, string>> => {
      const idByMonth = new Map<number, string>();
      for (const [i, updatedAt] of [...MONTHS.entries()].reverse()) {
        // biome-ignore lint/performance/noAwaitInLoops: fixtures in `_id` order
        const id = await seedPage({
          path: `/monthly/${i + 1}`,
          body: '[target](/monthly/target)',
          updatedAt,
        });
        idByMonth.set(i + 1, id.toString());
      }
      return idByMonth;
    };
    const idsOfMonths = (idByMonth: Map<number, string>, months: number[]) =>
      months.map((m) => idByMonth.get(m)).sort();

    it.each<[string, Scope, number[], object]>([
      ['all pages', { kind: 'all' }, [1, 2, 3, 4, 5, 6], { coverage: 'all' }],
      [
        'pages edited since a date',
        { kind: 'since', since: MONTHS[3] },
        [4, 5, 6],
        { coverage: 'partial', coveredSince: MONTHS[3] },
      ],
      [
        'the newest N pages',
        { kind: 'maxPages', maxPages: 2 },
        [5, 6],
        { coverage: 'partial', coveredSince: MONTHS[4] },
      ],
      [
        'more newest pages than the wiki has',
        { kind: 'maxPages', maxPages: 50 },
        [1, 2, 3, 4, 5, 6],
        { coverage: 'all' },
      ],
    ])('%s processes only the pages in range and records the coverage', async (_name, scope, months, coverage) => {
      const idByMonth = await seedMonthly();
      await requestRun(scope);

      await createCron().cron.runPendingJob();

      expect(await sourcesWithRows()).toEqual(idsOfMonths(idByMonth, months));
      expect(await readJob()).toMatchObject({
        status: 'complete',
        runTotal: months.length,
        processed: months.length,
        ...coverage,
      });
    });

    it('walks only the gap on a wider second run and widens the coverage', async () => {
      const idByMonth = await seedMonthly();
      await requestRun({ kind: 'since', since: MONTHS[3] });
      await createCron().cron.runPendingJob();
      await prisma.pagelinks.deleteMany({});

      await requestRun({ kind: 'since', since: MONTHS[1] });
      await createCron().cron.runPendingJob();

      expect(await sourcesWithRows()).toEqual(idsOfMonths(idByMonth, [2, 3]));
      expect(await readJob()).toMatchObject({
        runTotal: 2,
        coverage: 'partial',
        coveredSince: MONTHS[1],
      });

      await prisma.pagelinks.deleteMany({});
      await requestRun({ kind: 'all' });
      await createCron().cron.runPendingJob();

      expect(await sourcesWithRows()).toEqual(idsOfMonths(idByMonth, [1]));
      expect(await readJob()).toMatchObject({ runTotal: 1, coverage: 'all' });
    });

    it('finishes at once, changing nothing, for a scope already covered', async () => {
      await seedMonthly();
      await requestRun({ kind: 'since', since: MONTHS[1] });
      await createCron().cron.runPendingJob();
      await prisma.pagelinks.deleteMany({});

      await requestRun({ kind: 'since', since: MONTHS[3] });
      await createCron().cron.runPendingJob();

      expect(await readRows()).toEqual([]);
      expect(await readJob()).toMatchObject({
        status: 'complete',
        runTotal: 0,
        processed: 0,
        coverage: 'partial',
        coveredSince: MONTHS[1],
      });
    });
  });

  describe('pages it cannot index', () => {
    it('skips a page whose every attempt fails, counts it, and completes the walk', async () => {
      const [ok1, bad, ok2] = mintIds(3);
      await seedPage({ id: ok1, path: '/f/1', body: '[x](/f/x)' });
      await seedPage({ id: bad, path: '/f/2', body: 'FAIL-EVERY-TIME' });
      await seedPage({ id: ok2, path: '/f/3', body: '[x](/f/x)' });
      await requestRun({ kind: 'all' });

      await createCron().cron.runPendingJob();

      expect(mocks.extractionsOfFailingBody).toBe(5);
      expect(await sourcesWithRows()).toEqual([ok1, ok2].map(String).sort());
      expect(await readJob()).toMatchObject({
        status: 'complete',
        processed: 3,
        skippedPages: 1,
      });
    });

    it('skips a page whose body is over the size cap without parsing it', async () => {
      const [small, large] = mintIds(2);
      await seedPage({ id: small, path: '/cap/small', body: '[x](/cap/x)' });
      await seedPage({
        id: large,
        path: '/cap/large',
        body: `[x](/cap/x)\n\n${'a'.repeat(2048)}`,
      });
      await requestRun({ kind: 'all' });

      await createCron({
        pacing: { ...DEFAULT_PACING, maxBodyKiB: 1 },
      }).cron.runPendingJob();

      expect(await sourcesWithRows()).toEqual([small.toString()]);
      expect(await readJob()).toMatchObject({
        status: 'complete',
        processed: 2,
        skippedPages: 1,
      });
    });
  });

  describe('self-stop', () => {
    it('keeps the poll through the run, and the next tick after it ends complete stops it', async () => {
      await seedPage({ path: '/done/a', body: '[b](/done/b)' });
      await requestRun({ kind: 'all' });
      const { cron } = createCron({ armed: true });

      await cron.runPendingJob();

      expect(await readJob()).toMatchObject({ status: 'complete' });
      expect(cron.isJobRunning()).toBe(true);

      await cron.runPendingJob();

      expect(cron.isJobRunning()).toBe(false);
    });

    it.each([
      { status: 'idle' },
      { status: 'stopped' },
      { status: 'failed', retryAt: null },
    ])('stops the poll on a tick that finds $status', async (set) => {
      await patchJob(set);
      const { cron } = createCron({ armed: true });

      await cron.runPendingJob();

      expect(cron.isJobRunning()).toBe(false);
    });

    it('stops the poll on a tick that finds the job document missing', async () => {
      await prisma.pagelinkbackfilljobs.deleteMany({});
      const { cron } = createCron({ armed: true });

      await cron.runPendingJob();

      expect(cron.isJobRunning()).toBe(false);
      expect(await prisma.pagelinkbackfilljobs.count()).toBe(0);
    });

    it('keeps the poll while another instance holds a live run, so it can take over', async () => {
      await patchJob({
        status: 'running',
        claimedBy: 'other-instance',
        leaseExpiresAt: { $date: '2999-01-01T00:00:00Z' },
      });
      const { cron } = createCron({ armed: true });

      await cron.runPendingJob();

      expect(cron.isJobRunning()).toBe(true);
      expect(await readJob()).toMatchObject({ claimedBy: 'other-instance' });
    });

    it('claimNow starts a stopped poll and runs the request without waiting for a tick', async () => {
      await seedPage({ path: '/now/a', body: '[b](/now/b)' });
      await requestRun({ kind: 'all' });
      const { cron } = createCron();
      trackArmedCron(cron);
      expect(cron.isJobRunning()).toBe(false);

      await cron.claimNow();

      expect(cron.isJobRunning()).toBe(true);
      expect(await readJob()).toMatchObject({
        status: 'complete',
        coverage: 'all',
        processed: 1,
      });
    });
  });

  describe('a failed run', () => {
    // An unknown scope fails the run at its first claim, before any checkpoint.
    const requestFailingRun = () =>
      patchJob({
        status: 'requested',
        requestedScope: { kind: 'no-such-scope', maxPages: null, since: null },
        failedAttempts: 0,
        retryAt: null,
      });
    const makeRetryDue = () =>
      patchJob({ retryAt: { $date: '2000-01-01T00:00:00Z' } });
    /** The DB clock sets `retryAt`; allow for it differing from this process's clock. */
    const CLOCK_SKEW_MS = 5000;

    it('is not retried before its retryAt, and the poll waits for it', async () => {
      await seedPage({ path: '/retry/a', body: '[x](/retry/x)' });
      await requestFailingRun();
      const { cron } = createCron({ armed: true });

      await cron.runPendingJob();
      expect(await readJob()).toMatchObject({
        status: 'failed',
        lastError: expect.stringMatching(/unknown backfill scope/),
        failedAttempts: 1,
        claimedBy: null,
      });

      await patchJob({
        requestedScope: { kind: 'all', maxPages: null, since: null },
      });
      await cron.runPendingJob();

      expect(await readJob()).toMatchObject({ status: 'failed' });
      expect(cron.isJobRunning()).toBe(true);

      await makeRetryDue();
      await cron.runPendingJob();

      expect(await readJob()).toMatchObject({
        status: 'complete',
        coverage: 'all',
        processed: 1,
        failedAttempts: 0,
        retryAt: null,
      });
    });

    it('waits 5, 15 then 30 minutes between failures in a row, then is left for the admin and the poll stops', async () => {
      await seedPage({ path: '/retry/a', body: '[x](/retry/x)' });
      await requestFailingRun();
      const { cron } = createCron({ armed: true });

      for (const [attempt, delayMs] of BACKFILL_RETRY_DELAYS_MS.entries()) {
        const before = Date.now();
        // biome-ignore lint/performance/noAwaitInLoops: each retry follows the previous failure
        await cron.runPendingJob();
        const job = await readJob();
        expect(job).toMatchObject({
          status: 'failed',
          failedAttempts: attempt + 1,
        });
        const retryAt = job?.retryAt?.getTime() ?? Number.NaN;
        expect(retryAt).toBeGreaterThanOrEqual(
          before + delayMs - CLOCK_SKEW_MS,
        );
        expect(retryAt).toBeLessThanOrEqual(
          Date.now() + delayMs + CLOCK_SKEW_MS,
        );
        await makeRetryDue();
      }
      expect(BACKFILL_RETRY_DELAYS_MS).toEqual([300_000, 900_000, 1_800_000]);

      await cron.runPendingJob();

      expect(await readJob()).toMatchObject({
        status: 'failed',
        failedAttempts: 4,
        retryAt: null,
      });
      expect(cron.isJobRunning()).toBe(true);

      await cron.runPendingJob();

      expect(cron.isJobRunning()).toBe(false);
    });
  });
});
