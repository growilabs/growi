import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import type { Db } from 'mongodb';

import type { BackfillPacing } from '../pacing';
import type { WindowMeasurement } from './measure-window.test-kit';
import type { PacedRunTrace } from './paced-run.test-kit';
import type { SeededDataset } from './perf-dataset.test-kit';
import {
  checkpointGaps,
  cyclesByProfile,
  meanRestOvershootMs,
  pageCycles,
  predictionGrid,
} from './run-analysis.test-kit';
import type { RunSpec } from './run-spec.test-kit';
import type {
  EventLoopDelay,
  ResolverFootprint,
} from './runtime-probes.test-kit';
import {
  type Distribution,
  formatDistribution,
  MIB,
  summarize,
} from './stats.test-kit';

const PREDICTION_DUTIES = [25, 33, 40, 50, 100];
const PREDICTION_RATES = [20, 25, 30, 100_000];

export interface RunInputs {
  readonly spec: RunSpec;
  readonly pacing: BackfillPacing;
  readonly dataset: SeededDataset;
  readonly seedMs: number;
  readonly footprint: ResolverFootprint;
  /** Background commands per second with neither the probe nor the job running. */
  readonly idleRate: number;
  readonly baseline: WindowMeasurement<unknown>;
  readonly job: WindowMeasurement<PacedRunTrace>;
  readonly hubRowsAfterRun: number;
}

/** Derives the job-only database figures by removing the background and the probe's share. */
export const buildRunSummary = (input: RunInputs) => {
  const { spec, dataset, baseline, job, idleRate } = input;
  const trace = job.result;
  const commandsPerRead =
    baseline.liveReads.issued === 0
      ? 0
      : (baseline.delta.totalCommands - idleRate * baseline.delta.seconds) /
        baseline.liveReads.issued;
  const jobCommands =
    job.delta.totalCommands -
    idleRate * job.delta.seconds -
    commandsPerRead * job.liveReads.issued;
  const steadyOtherRate = idleRate + commandsPerRead * spec.readsPerSecond;
  const { paths: _paths, profileByIndex, ...datasetFigures } = dataset;
  const processed = trace.job.processed;

  return {
    spec,
    pacing: input.pacing,
    leaseMs: trace.leaseMs,
    dataset: {
      ...datasetFigures,
      hubId: dataset.hubId.toString(),
      seedMs: input.seedMs,
    },
    resolverFootprint: input.footprint,
    idleCommandsPerSecond: idleRate,
    commandsPerLiveRead: commandsPerRead,
    baseline: {
      liveReads: baseline.liveReads,
      runtime: baseline.runtime,
      delta: baseline.delta,
    },
    job: {
      wallMs: trace.wallMs,
      pagesPerSecond: processed / (trace.wallMs / 1000),
      job: trace.job,
      retryBackoffs: trace.retryBackoffs,
      firstSpanMs: trace.busySpansMs[0],
      pageCycleMs: summarize(pageCycles(trace)),
      pageCycleMsByProfile: cyclesByProfile(trace, profileByIndex),
      checkpoints: trace.checkpointAtMs.length,
      checkpointGapMs: checkpointGaps(trace),
      achievedDutyPercent:
        (trace.busySpansMs.reduce((a, b) => a + b, 0) / trace.wallMs) * 100,
      meanRestOvershootMs: meanRestOvershootMs(trace),
      liveReads: job.liveReads,
      runtime: job.runtime,
      delta: job.delta,
      jobCommands,
      jobCommandsPerPage: jobCommands / processed,
      jobCommandsPerSecond: jobCommands / job.delta.seconds,
      jobCommandsPerSecondByWindow: job.windowRates.map(
        (rate) => rate - steadyOtherRate,
      ),
      oplogEntriesPerPage:
        job.delta.oplog == null ? null : job.delta.oplog.entries / processed,
      oplogBytesPerPage:
        job.delta.oplog == null ? null : job.delta.oplog.bytes / processed,
      hubRowsAfterRun: input.hubRowsAfterRun,
    },
    predictions: predictionGrid(trace, PREDICTION_DUTIES, PREDICTION_RATES),
    rawBusySpansMs: trace.busySpansMs.map((v) => Math.round(v * 100) / 100),
  };
};

export type RunSummary = ReturnType<typeof buildRunSummary>;

export const describeEnvironment = async (db: Db) => {
  const buildInfo = await db.admin().command({ buildInfo: 1 });
  const gfmTable = JSON.parse(
    await readFile(
      path.resolve('node_modules/micromark-extension-gfm-table/package.json'),
      'utf8',
    ),
  ).version;
  return {
    database: db.databaseName,
    node: process.version,
    cpu: os.cpus()[0]?.model,
    cores: os.cpus().length,
    totalMemMiB: Math.round(os.totalmem() / MIB),
    // Production sets --max-heap-size from the container's memory limit (docker-entrypoint.ts).
    heapLimitMiB: Math.round(v8.getHeapStatistics().heap_size_limit / MIB),
    mongo: buildInfo.version,
    // Table parse time depends on it: up to 2.1.1 quadratic in cells, 2.1.2 linear.
    gfmTable,
  };
};

export const writeRunResult = async (
  environment: unknown,
  summary: RunSummary,
): Promise<string> => {
  const outDir = path.resolve('tmp/backfill-perf');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outFile = path.join(
    outDir,
    `b34-${summary.spec.label.replace(/\W+/g, '_')}-${stamp}.json`,
  );
  await mkdir(outDir, { recursive: true });
  await writeFile(
    outFile,
    JSON.stringify({ environment, ...summary }, null, 2),
  );
  return outFile;
};

const mib = (bytes: number): string => `${(bytes / MIB).toFixed(1)} MiB`;

const formatEventLoop = (histograms: readonly EventLoopDelay[]): string =>
  histograms
    .map(
      (h) =>
        `r${h.resolutionMs} p50 ${h.p50Ms.toFixed(1)} p99 ${h.p99Ms.toFixed(1)} max ${h.maxMs.toFixed(1)}`,
    )
    .join(' | ');

const formatReads = (latency: Readonly<Record<string, Distribution>>): string =>
  Object.entries(latency)
    .map(([name, d]) => `${name} ${formatDistribution(d)}`)
    .join('\n    ');

export const formatRunSummary = (s: RunSummary): string => {
  const { spec, job, baseline, resolverFootprint: fp, dataset } = s;
  const oplog = job.delta.oplog;
  return [
    `[B3.4] ${spec.label}: ${dataset.pages} pages, avg body ${dataset.avgBodyBytes} B, mix ${JSON.stringify(dataset.profileCounts)}`,
    `  duration ${(job.wallMs / 60_000).toFixed(1)} min, ${job.pagesPerSecond.toFixed(1)} pages/s, achieved duty ${job.achievedDutyPercent.toFixed(1)}%, rest overshoot ${job.meanRestOvershootMs.toFixed(2)} ms`,
    `  page cycle ms ${formatDistribution(job.pageCycleMs)}`,
    `  checkpoint gap ms ${formatDistribution(job.checkpointGapMs)} (lease ${s.leaseMs} ms)`,
    `  event loop (job)      ${formatEventLoop(job.runtime.eventLoopDelay)}`,
    `  event loop (baseline) ${formatEventLoop(baseline.runtime.eventLoopDelay)}`,
    `  live reads (job)\n    ${formatReads(job.liveReads.latencyMs)}`,
    `  live reads (baseline)\n    ${formatReads(baseline.liveReads.latencyMs)}`,
    `  db job-only ${job.jobCommandsPerSecond.toFixed(1)} cmd/s avg, ${job.jobCommandsPerPage.toFixed(2)} cmd/page, 10 s window max ${Math.max(...job.jobCommandsPerSecondByWindow).toFixed(1)} cmd/s; raw ${JSON.stringify(job.delta.commands)}`,
    `  writes +${job.delta.pagelinks.rowsAdded} rows, +${mib(job.delta.pagelinks.dataBytesAdded)} data, +${mib(job.delta.pagelinks.indexBytesAdded)} index; oplog ${oplog == null ? 'not covered' : `${oplog.entries} entries / ${mib(oplog.bytes)} (${(job.oplogBytesPerPage ?? 0).toFixed(0)} B/page)`}`,
    `  resolver ${fp.pages} pages: load ${fp.loadMs.toFixed(0)} ms, retained heap ${mib(fp.retained.heapUsed)} ext ${mib(fp.retained.external)} rss ${mib(fp.retained.rss)} (${fp.retainedBytesPerPage.toFixed(0)} B/page), before gc heap ${mib(fp.beforeGc.heapUsed)}`,
    `  memory peak job heap ${mib(job.runtime.memoryPeak.heapUsed)} rss ${mib(job.runtime.memoryPeak.rss)} | baseline heap ${mib(baseline.runtime.memoryPeak.heapUsed)} rss ${mib(baseline.runtime.memoryPeak.rss)}`,
  ].join('\n');
};
