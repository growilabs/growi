import type { Types } from 'mongoose';

import { prisma } from '~/utils/prisma';

import {
  createCron,
  FORCE_CHECKPOINT_MS,
  mintIds,
  patchJob,
  readJob,
  readRows,
  registerCronFixtureHooks,
  requestRun,
  resetJobAndRows,
  type Scope,
  seedPage,
  sourcesWithRows,
} from './cron.test-kit';

registerCronFixtureHooks();

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8].map(
  (m) => new Date(`2026-0${m}-01T00:00:00Z`),
);

/**
 * Page i is edited in month i + 1 and links forward by path and back by permalink, so every row
 * carries a resolved `toPageId` and links cross any `updatedAt` boundary in both directions.
 */
const seedLinkedChain = async (count: number): Promise<Types.ObjectId[]> => {
  const ids = mintIds(count);
  for (const [i, id] of ids.entries()) {
    const links = [`[next](/recovery/${i + 1})`, '[missing](/recovery/none)'];
    if (i > 0) links.push(`[previous](/${ids[i - 1]})`);
    // biome-ignore lint/performance/noAwaitInLoops: fixtures in `_id` order
    await seedPage({
      id,
      path: `/recovery/${i}`,
      body: links.join('\n\n'),
      updatedAt: MONTHS[i],
    });
  }
  return ids;
};

/** The rows one uninterrupted all-pages run writes, read back and then cleared with the job. */
const uninterruptedRunRows = async () => {
  await requestRun({ kind: 'all' });
  await createCron().cron.runPendingJob();
  const rows = await readRows();
  expect(rows.length).toBeGreaterThan(0);
  await resetJobAndRows();
  return rows;
};

const idsAsSortedStrings = (ids: Types.ObjectId[]) => ids.map(String).sort();

const EXPIRED_LEASE = { leaseExpiresAt: { $date: '2000-01-01T00:00:00Z' } };

describe('PageLinkBackfillCron recovery (integration)', () => {
  it('lets another instance take over a killed run once its lease lapses, and redoes the pages past the marker', async () => {
    const ids = await seedLinkedChain(6);
    const baseline = await uninterruptedRunRows();
    await requestRun({ kind: 'all' });
    const killed = Promise.withResolvers<void>();
    // Never settled while the test runs: the owner is dead, not failed. Rejected at the end only
    // to let the stranded call return.
    const hang = Promise.withResolvers<void>();
    const first = createCron({
      onSleep: ({ sleeps, advance }) => {
        if (sleeps === 1) advance(FORCE_CHECKPOINT_MS);
        if (sleeps === 3) {
          killed.resolve();
          return hang.promise;
        }
      },
    });

    const firstRun = first.cron.runPendingJob();
    try {
      await killed.promise;

      // Pages 0 and 1 are checkpointed; page 2 has rows but is past the marker.
      expect(await readJob()).toMatchObject({
        status: 'running',
        claimedBy: expect.any(String),
        progressMarker: ids[1].toString(),
        processed: 2,
        runTotal: 6,
      });
      expect(await sourcesWithRows()).toEqual(
        idsAsSortedStrings(ids.slice(0, 3)),
      );

      await patchJob(EXPIRED_LEASE);
      const second = createCron();
      await second.cron.runPendingJob();

      expect(second.emitted[0]).toMatchObject({
        status: 'running',
        processed: 2,
        runTotal: 6,
      });
      expect(await readJob()).toMatchObject({
        status: 'complete',
        coverage: 'all',
        claimedBy: null,
        runTotal: 6,
        processed: 6,
      });
      expect(await readRows()).toEqual(baseline);
    } finally {
      hang.reject(new Error('the killed run is released'));
      await firstRun;
    }

    // The stranded owner's late ending is fenced out.
    expect(await readJob()).toMatchObject({
      status: 'complete',
      lastError: null,
    });
    expect(await readRows()).toEqual(baseline);
  });

  it('lets only one of two instances walk a run, even when the second claims while the first is mid-walk', async () => {
    await seedLinkedChain(4);
    const baseline = await uninterruptedRunRows();
    await requestRun({ kind: 'all' });
    const firstParked = Promise.withResolvers<void>();
    const releaseFirst = Promise.withResolvers<void>();
    const first = createCron({
      onSleep: ({ sleeps }) => {
        if (sleeps !== 1) return;
        firstParked.resolve();
        return releaseFirst.promise;
      },
    });
    const second = createCron();
    let ownerBeforeSecond: string | null | undefined;
    let ownerAfterSecond: string | null | undefined;

    const firstRun = first.cron.runPendingJob();
    try {
      await firstParked.promise;
      ownerBeforeSecond = (await readJob())?.claimedBy;
      await second.cron.runPendingJob();
      ownerAfterSecond = (await readJob())?.claimedBy;
    } finally {
      // Awaited on every path, so the first walk cannot run on into the next test's reset.
      releaseFirst.resolve();
      await firstRun;
    }

    expect(ownerBeforeSecond).toEqual(expect.any(String));
    expect(ownerAfterSecond).toBe(ownerBeforeSecond);
    expect(second.emitted).toEqual([]);
    expect(first.emitted.at(-1)).toMatchObject({
      status: 'complete',
      processed: 4,
      runTotal: 4,
    });
    expect(await readJob()).toMatchObject({
      status: 'complete',
      processed: 4,
      runTotal: 4,
    });
    expect(await readRows()).toEqual(baseline);
  });

  it.each<[string, Scope]>([
    ['pages edited since a date', { kind: 'since', since: MONTHS[3] }],
    ['the newest N pages', { kind: 'maxPages', maxPages: 3 }],
  ])('ends a run over %s followed by an all-pages run with the rows of one all-pages run, walking only the gap', async (_name, boundedScope) => {
    const ids = await seedLinkedChain(6);
    const baseline = await uninterruptedRunRows();
    await requestRun(boundedScope);
    await createCron().cron.runPendingJob();
    expect(await sourcesWithRows()).toEqual(idsAsSortedStrings(ids.slice(3)));

    await requestRun({ kind: 'all' });
    await createCron().cron.runPendingJob();

    expect(await readJob()).toMatchObject({
      status: 'complete',
      coverage: 'all',
      runTotal: 3,
      processed: 3,
    });
    expect(await readRows()).toEqual(baseline);
  });

  it('ends a run stopped mid-walk and resumed with the rows of an uninterrupted run, leaving the coverage alone at the stop', async () => {
    const ids = await seedLinkedChain(8);
    const baseline = await uninterruptedRunRows();
    // An earlier partial run, so the stop has a coverage it could wrongly move.
    await requestRun({ kind: 'since', since: MONTHS[4] });
    await createCron().cron.runPendingJob();
    const coverageBefore = {
      coverage: 'partial',
      coveredSince: MONTHS[4],
    };
    expect(await readJob()).toMatchObject(coverageBefore);

    await requestRun({ kind: 'all' });
    let stopWritten: unknown;
    const stopping = createCron({
      onSleep: async ({ sleeps, advance }) => {
        if (sleeps !== 1) return;
        stopWritten = await prisma.pagelinkbackfilljobs.requestStop();
        advance(FORCE_CHECKPOINT_MS);
      },
    });
    await stopping.cron.runPendingJob();

    expect(stopWritten).not.toBeNull();
    expect(await readJob()).toMatchObject({
      status: 'stopped',
      processed: 2,
      runTotal: 4,
      ...coverageBefore,
    });
    expect(await sourcesWithRows()).toEqual(
      idsAsSortedStrings([...ids.slice(0, 2), ...ids.slice(4)]),
    );

    expect(await prisma.pagelinkbackfilljobs.requestResume()).not.toBeNull();
    await createCron().cron.runPendingJob();

    expect(await readJob()).toMatchObject({
      status: 'complete',
      coverage: 'all',
      processed: 4,
      runTotal: 4,
    });
    expect(await readRows()).toEqual(baseline);
  });

  it('does not let a Stop clicked as a run finishes stop the next run', async () => {
    await seedLinkedChain(6);
    await requestRun({ kind: 'since', since: MONTHS[3] });
    let flagAfterStop: boolean | undefined;
    const finishing = createCron({
      onSleep: async ({ sleeps, advance }) => {
        // Page 2 of 3 checkpoints; the Stop lands in the last page's rest, after it.
        if (sleeps === 1) advance(FORCE_CHECKPOINT_MS);
        if (sleeps === 3) {
          await prisma.pagelinkbackfilljobs.requestStop();
          flagAfterStop = (await readJob())?.stopRequested;
        }
      },
    });

    await finishing.cron.runPendingJob();

    expect(flagAfterStop).toBe(true);
    expect(finishing.emitted.at(-1)).toMatchObject({ status: 'complete' });
    expect(await readJob()).toMatchObject({
      status: 'complete',
      stopRequested: false,
      coverage: 'partial',
    });

    // The patch helper, not the start endpoint: that write clears the flag itself, which would
    // hide whether the run's own ending did.
    await requestRun({ kind: 'all' });
    const next = createCron({
      // Every page after the first checkpoints, so a surviving flag would be read.
      onSleep: ({ advance }) => advance(FORCE_CHECKPOINT_MS),
    });
    await next.cron.runPendingJob();

    expect(next.emitted.map((e) => e.status)).not.toContain('stopped');
    expect(await readJob()).toMatchObject({
      status: 'complete',
      coverage: 'all',
      processed: 3,
      runTotal: 3,
    });
  });
});
