import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

import { prisma } from '~/utils/prisma';

import { BackfillScopeKind } from '../../../../interfaces/page-link-backfill';
import { PageLinkBackfillCron } from '../cron';
import {
  BACKFILL_PAGE_RETRY_BACKOFF_MS,
  type BackfillPacing,
  backfillLeaseMsFor,
} from '../pacing';

// Due only at New Year's midnight and never armed: the run below is driven by `runPendingJob`,
// so no real minute tick can claim, overlap or stop the poll mid-measurement.
const NEVER_DURING_RUN = '0 0 1 1 *';

export interface PacedRunTrace {
  readonly wallMs: number;
  readonly leaseMs: number;
  readonly job: {
    readonly status: string;
    readonly processed: number;
    readonly runTotal: number | null;
    readonly skippedPages: number;
  };
  /** Time of each `running` progress emit after the run start, i.e. each checkpoint. */
  readonly checkpointAtMs: readonly number[];
  /**
   * Busy span before each rest: span k is page k's cycle, plus the batch read before pages
   * 0, 100, 200, ... and the checkpoint after the page when one fell due. Span 0 also carries
   * the run setup (scope, count, resolver load).
   */
  readonly busySpansMs: readonly number[];
  readonly requestedRestsMs: readonly number[];
  readonly actualRestsMs: readonly number[];
  readonly retryBackoffs: number;
}

/**
 * Runs one real backfill end to end: the admin's start request through the model, then the real
 * `PageLinkBackfillCron` claim and paced loop on the real clock. The sleep is the cron's own
 * (`setTimeout`, unref'd), wrapped only to record what it was asked for and how long it took.
 */
export const runPacedBackfill = async (params: {
  readonly pacing: BackfillPacing;
  readonly siteUrl: string;
}): Promise<PacedRunTrace> => {
  const jobs = prisma.pagelinkbackfilljobs;
  await jobs.ensureExists();
  const requested = await jobs.requestStart({ kind: BackfillScopeKind.ALL });
  if (requested == null) throw new Error('the start request was refused');

  const checkpointAtMs: number[] = [];
  const busySpansMs: number[] = [];
  const requestedRestsMs: number[] = [];
  const actualRestsMs: number[] = [];
  let retryBackoffs = 0;

  const startedAt = performance.now();
  let lastWake = startedAt;
  const cron = new PageLinkBackfillCron({
    cronSchedule: NEVER_DURING_RUN,
    pacing: params.pacing,
    getSiteUrl: () => params.siteUrl,
    emitProgress: (data) => {
      if (data.status === 'running') {
        checkpointAtMs.push(performance.now() - startedAt);
      }
    },
    now: () => performance.now(),
    sleep: async (ms) => {
      const sleepStart = performance.now();
      if (ms === BACKFILL_PAGE_RETRY_BACKOFF_MS) {
        retryBackoffs += 1;
      } else {
        busySpansMs.push(sleepStart - lastWake);
        requestedRestsMs.push(ms);
      }
      await sleep(ms, undefined, { ref: false });
      lastWake = performance.now();
      if (ms !== BACKFILL_PAGE_RETRY_BACKOFF_MS) {
        actualRestsMs.push(lastWake - sleepStart);
      }
    },
  });
  await cron.runPendingJob();
  const wallMs = performance.now() - startedAt;

  const job = await jobs.findFirst({});
  if (job == null) throw new Error('the job document is gone');
  return {
    wallMs,
    leaseMs: backfillLeaseMsFor(params.pacing),
    job: {
      status: job.status,
      processed: job.processed,
      runTotal: job.runTotal,
      skippedPages: job.skippedPages,
    },
    checkpointAtMs,
    busySpansMs,
    requestedRestsMs,
    actualRestsMs,
    retryBackoffs,
  };
};
