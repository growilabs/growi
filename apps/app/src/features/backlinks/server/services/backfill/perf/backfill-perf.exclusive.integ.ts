import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import mongoose from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type { PageDocument, PageModel } from '~/server/models/page';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import { ensurePageLinkIndexes } from '../../../models/page-link-indexes';
import { extractInternalLinkPaths } from '../../extract-internal-link-paths';
import { findBacklinks } from '../../find-backlinks';
import { type BackfillPacing, resolveBackfillPacing } from '../pacing';
import { diffDb, snapshotDb } from './db-metrics.test-kit';
import type { LiveReadKind } from './live-read-probe.test-kit';
import { measureWindow } from './measure-window.test-kit';
import { runPacedBackfill } from './paced-run.test-kit';
import { type SeededDataset, seedDataset } from './perf-dataset.test-kit';
import {
  buildRunSummary,
  describeEnvironment,
  formatRunSummary,
  writeRunResult,
} from './run-report.test-kit';
import { envWholeNumber, parseRuns, type RunSpec } from './run-spec.test-kit';
import { measureResolverFootprint } from './runtime-probes.test-kit';

/*
 * B3.4 backfill performance run: the real `PageLinkBackfillCron` over a seeded wiki, on the real
 * clock, measuring duration, event-loop delay, live reads beside the job, the database side and
 * memory. A measurement harness, not a feature test: opt-in, never part of CI, and it expects a
 * real replica set (oplog growth does not exist on the default in-memory server):
 *
 *   MONGO_URI=mongodb://mongo:27017/growi?replicaSet=rs0 \
 *     BACKLINKS_BACKFILL_PERF=1 pnpm vitest run backfill-perf
 *
 * It is an `*.exclusive.integ.ts` file because the walk and the resolver read the whole `pages`
 * collection and every run empties it: the harness rewrites the database name to
 * `growi_test_exclusive_<workerId>`, so neither the dev `growi` database nor another test file's
 * fixtures are touched. Nothing else may use the mongod while it measures: the command counts
 * are server-wide. Results are printed and written as JSON to apps/app/tmp/backfill-perf/.
 *
 * Knobs:
 *   BACKLINKS_BACKFILL_PERF_RUNS   comma list of `dataset:pages@pacing[/capKiB][#reads]`
 *                                  (default tiny:10000@defaults#0,typical:45000@defaults)
 *       dataset: typical | tiny; pacing: `defaults` (the configured values) or duty/floor,
 *       e.g. 100/100000 for full speed; capKiB: body cap, which also sizes the near-cap and
 *       over-cap pages (default: the configured cap); reads: live reads per second beside the job
 *   BACKLINKS_BACKFILL_PERF_READS_PER_SECOND  default live-read rate          (default 10)
 *   BACKLINKS_BACKFILL_PERF_HUB_INBOUND       pages linking to the read hub   (default 2000)
 *   BACKLINKS_BACKFILL_PERF_BASELINE_SECONDS  no-job window before each run   (default 120)
 *   BACKLINKS_BACKFILL_PERF_SEED              dataset PRNG seed               (default 1)
 */

const isEnabled = process.env.BACKLINKS_BACKFILL_PERF === '1';

const SITE_URL = 'https://wiki.example.com';
const IDLE_SECONDS = 15;
const DEFAULT_RUNS = 'tiny:10000@defaults#0,typical:45000@defaults';

const configuredPacing = (): BackfillPacing =>
  resolveBackfillPacing({
    dutyCyclePercent: configManager.getConfig(
      'backlinks:backfillDutyCyclePercent',
    ),
    maxPagesPerSecond: configManager.getConfig(
      'backlinks:backfillMaxPagesPerSecond',
    ),
    maxBodyKiB: configManager.getConfig('backlinks:backfillMaxBodyKiB'),
  });

const pacingFor = (spec: RunSpec): BackfillPacing => {
  const defaults = configuredPacing();
  const maxBodyKiB = spec.capKiB ?? defaults.maxBodyKiB;
  return spec.pacing === 'defaults'
    ? { ...defaults, maxBodyKiB }
    : resolveBackfillPacing({
        dutyCyclePercent: spec.pacing.duty,
        maxPagesPerSecond: spec.pacing.floor,
        maxBodyKiB,
      });
};

const connection = () => {
  const db = mongoose.connection.db;
  if (db == null) throw new Error('no mongoose connection');
  return { db, client: mongoose.connection.getClient() };
};

const emptyCollections = async (): Promise<void> => {
  const { db } = connection();
  for (const name of [
    'pages',
    'revisions',
    'pagelinks',
    'pageredirects',
    'pagelinkbackfilljobs',
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: one large delete at a time
    await db.collection(name).deleteMany({});
  }
};

/** A guest opening a random page (page + body), and a guest opening the hub's backlinks. */
const liveReadKinds = (
  Page: PageModel,
  dataset: SeededDataset,
): LiveReadKind[] => [
  {
    name: 'pageRead',
    read: async (rand) => {
      const pagePath = dataset.paths[Math.floor(rand() * dataset.paths.length)];
      const page = await Page.findByPathAndViewer(pagePath, null, null, true);
      const revision = Array.isArray(page) ? undefined : page?.revision;
      if (revision == null) throw new Error(`no page at ${pagePath}`);
      return prisma.revisions.findUnique({
        where: { id: revision.toString() },
        select: { body: true },
      });
    },
  },
  {
    name: 'findBacklinks',
    read: () => findBacklinks(dataset.hubId, null, null),
  },
];

/** Background commands per second with neither the probe nor the job running. */
const measureIdleCommandRate = async (): Promise<number> => {
  const { db, client } = connection();
  const before = await snapshotDb(db, client);
  await sleep(IDLE_SECONDS * 1000);
  const idle = await diffDb(db, client, before, await snapshotDb(db, client));
  return idle.totalCommands / idle.seconds;
};

// biome-ignore lint/suspicious/noConsole: reporting the measurement is this test's purpose
const report = (...args: unknown[]): void => console.log(...args);

describe.skipIf(!isEnabled)('backlinks backfill performance (B3.4)', () => {
  let Page: PageModel;

  beforeAll(async () => {
    await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    await ensurePageLinkIndexes(connection().db);
    // The first extraction loads the unified stack and the first Prisma call connects.
    await extractInternalLinkPaths('[warm](/warm)', '/warm', SITE_URL);
  });

  afterAll(async () => {
    if (mongoose.connection.db != null) await emptyCollections();
  }, 10 * 60_000);

  it(
    'measures each configured run and writes the results',
    async () => {
      const seed = envWholeNumber('BACKLINKS_BACKFILL_PERF_SEED', 1);
      const hubInbound = envWholeNumber(
        'BACKLINKS_BACKFILL_PERF_HUB_INBOUND',
        2000,
      );
      const baselineMs =
        envWholeNumber('BACKLINKS_BACKFILL_PERF_BASELINE_SECONDS', 120) * 1000;
      const runs = parseRuns(
        process.env.BACKLINKS_BACKFILL_PERF_RUNS ?? DEFAULT_RUNS,
        envWholeNumber('BACKLINKS_BACKFILL_PERF_READS_PER_SECOND', 10),
      );
      const conn = connection();
      const environment = await describeEnvironment(conn.db);
      report('[B3.4] environment', environment);

      for (const spec of runs) {
        // biome-ignore lint/performance/noAwaitInLoops: runs are sequential so they cannot contend
        await emptyCollections();
        await prisma.pagelinkbackfilljobs.ensureExists();
        const pacing = pacingFor(spec);
        const seedStarted = performance.now();
        const dataset = await seedDataset(conn.db, {
          dataset: spec.dataset,
          count: spec.pages,
          siteUrl: SITE_URL,
          seed,
          hubInbound,
          capKiB: pacing.maxBodyKiB,
        });
        const seedMs = performance.now() - seedStarted;
        const footprint = await measureResolverFootprint(dataset.pages);
        const idleRate = await measureIdleCommandRate();

        const kinds = liveReadKinds(Page, dataset);
        const probe = { readsPerSecond: spec.readsPerSecond, kinds };
        const baseline = await measureWindow(conn, { ...probe, seed }, () =>
          sleep(baselineMs),
        );
        const job = await measureWindow(
          conn,
          { ...probe, seed: seed + 1 },
          () => runPacedBackfill({ pacing, siteUrl: SITE_URL }),
        );
        const hubRowsAfterRun = await prisma.pagelinks.count({
          where: { toPageId: dataset.hubId.toString() },
        });

        const summary = buildRunSummary({
          spec,
          pacing,
          dataset,
          seedMs,
          footprint,
          idleRate,
          baseline,
          job,
          hubRowsAfterRun,
        });
        const outFile = await writeRunResult(environment, summary);
        report(`${formatRunSummary(summary)}\n  written to ${outFile}`);

        // A run over an empty, partly failed or differently shaped dataset would still print numbers.
        const trace = job.result;
        expect(trace.job.status).toBe('complete');
        expect(trace.job.runTotal).toBe(dataset.pages);
        expect(trace.job.processed).toBe(dataset.pages);
        expect(trace.job.skippedPages).toBe(dataset.overCapPages);
        expect(trace.retryBackoffs).toBe(0);
        expect(trace.busySpansMs).toHaveLength(dataset.pages);
        expect(job.liveReads.failed).toBe(0);
        expect(hubRowsAfterRun).toBe(dataset.hubInbound);
      }
    },
    24 * 60 * 60_000,
  );
});
