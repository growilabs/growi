import mongoose from 'mongoose';

import type { PageDocument, PageModel } from '~/server/models/page';
import { prisma } from '~/utils/prisma';

import {
  type BacklinksBackfillJobState,
  BacklinksBackfillJobStatus,
  type BacklinksBackfillState,
} from '../../../interfaces/page-link-backfill';
import type { BackfillJobRow } from '../../models/parse-backfill-job-row';
import {
  type BackfillCoverage,
  backfillPageFilter,
  toBackfillCoverage,
} from './range';

const JOB_STATUSES: ReadonlySet<string> = new Set(
  Object.values(BacklinksBackfillJobStatus),
);

const isJobStatus = (status: string): status is BacklinksBackfillJobStatus =>
  JOB_STATUSES.has(status);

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
 * The job state with the not-included count, as GET returns it.
 *
 * @throws when the stored status is not one the job writes
 */
export const toBacklinksBackfillState = (
  job: BackfillJobRow,
  notIncludedCount: number | null,
): BacklinksBackfillState => ({
  ...toBacklinksBackfillJobState(job),
  notIncludedCount,
});

// Computed on read, not stored, and only where coverage is partial: design.md, "Counts shown
// to the admin".
const countNotIncluded = (
  coverage: BackfillCoverage,
): Promise<number> | null =>
  coverage.coverage === 'partial'
    ? mongoose
        .model<PageDocument, PageModel>('Page')
        .countDocuments(
          backfillPageFilter({ from: null, until: coverage.coveredSince }),
        )
        .exec()
    : null;

/**
 * The job state with the not-included count, as GET returns it; recreates the job document idle
 * if it is missing, as the admin commands do.
 */
export const readBacklinksBackfillState =
  async (): Promise<BacklinksBackfillState> => {
    const jobs = prisma.pagelinkbackfilljobs;
    await jobs.ensureExists();
    const job = await jobs.findFirst({});
    if (job == null) throw new Error('backfill job document is missing');
    const notIncludedCount = await countNotIncluded(
      toBackfillCoverage(job.coverage, job.coveredSince),
    );
    return toBacklinksBackfillState(job, notIncludedCount);
  };
