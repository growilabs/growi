import mongoose from 'mongoose';

import type { PageDocument, PageModel } from '~/server/models/page';
import { prisma } from '~/utils/prisma';

import {
  type BacklinksBackfillJobState,
  BacklinksBackfillJobStatus,
  type BacklinksBackfillState,
} from '../../interfaces/page-link-backfill';
import type { BackfillJobRow } from '../models/parse-backfill-job-row';
import {
  BACKFILL_PAGE_CONDITION,
  type BackfillCoverage,
  backfillPageFilter,
  runRangeFor,
  toBackfillCoverage,
} from './backfill-range';

const JOB_STATUSES: ReadonlySet<string> = new Set(
  Object.values(BacklinksBackfillJobStatus),
);

const isJobStatus = (status: string): status is BacklinksBackfillJobStatus =>
  JOB_STATUSES.has(status);

interface BackfillPageCounts {
  readonly notIncludedCount: number;
  readonly totalPageCount: number;
}

/**
 * The job document as the admin sees it. The claim (`claimedBy`, which names a host and pid) is
 * left out.
 *
 * @throws when the stored status is not one the job writes
 */
export const toBacklinksBackfillJobState = (
  job: BackfillJobRow,
): BacklinksBackfillJobState => {
  if (!isJobStatus(job.status)) {
    throw new Error(`unknown backfill job status: ${job.status}`);
  }
  const coverage = toBackfillCoverage(job.coverage, job.coveredSince);
  return {
    status: job.status,
    stopRequested: job.stopRequested,
    processed: job.processed,
    runTotal: job.runTotal,
    skippedPages: job.skippedPages,
    coverage: coverage.coverage,
    coveredSince:
      coverage.coverage === 'partial'
        ? coverage.coveredSince.toISOString()
        : null,
    completedAt: job.completedAt?.toISOString() ?? null,
    lastError: job.lastError,
    failedAttempts: job.failedAttempts,
    retryAt: job.retryAt?.toISOString() ?? null,
  };
};

/**
 * The job state with its page counts, as GET returns it.
 *
 * @throws when the stored status is not one the job writes
 */
export const toBacklinksBackfillState = (
  job: BackfillJobRow,
  counts: BackfillPageCounts,
): BacklinksBackfillState => ({
  ...toBacklinksBackfillJobState(job),
  ...counts,
});

const countPages = (filter: Record<string, unknown>): Promise<number> =>
  mongoose.model<PageDocument, PageModel>('Page').countDocuments(filter).exec();

// Computed on read, not stored: design.md, "Counts shown to the admin".
const countPagesFor = async (
  coverage: BackfillCoverage,
): Promise<BackfillPageCounts> => {
  // Not included = what a run over every page would still walk.
  const range = runRangeFor(null, coverage);
  const [totalPageCount, notIncludedCount] = await Promise.all([
    countPages(BACKFILL_PAGE_CONDITION),
    range == null ? 0 : countPages(backfillPageFilter(range)),
  ]);
  return { totalPageCount, notIncludedCount };
};

/**
 * The job state with its page counts, as GET returns it; recreates the job document idle if it
 * is missing, as the admin commands do.
 */
export const readBacklinksBackfillState =
  async (): Promise<BacklinksBackfillState> => {
    const jobs = prisma.pagelinkbackfilljobs;
    await jobs.ensureExists();
    const job = await jobs.findFirst({});
    if (job == null) throw new Error('backfill job document is missing');
    const counts = await countPagesFor(
      toBackfillCoverage(job.coverage, job.coveredSince),
    );
    return toBacklinksBackfillState(job, counts);
  };
