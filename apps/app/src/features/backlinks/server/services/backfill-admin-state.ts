import type {
  BacklinksBackfillJobState,
  BacklinksBackfillJobStatus,
  BacklinksBackfillState,
} from '../../interfaces/page-link-backfill';
import type { BackfillJobRow } from '../models/parse-backfill-job-row';
import { toBackfillCoverage } from './backfill-range';

const JOB_STATUSES: ReadonlySet<string> = new Set<BacklinksBackfillJobStatus>([
  'idle',
  'requested',
  'running',
  'stopped',
  'complete',
  'failed',
]);

const isJobStatus = (status: string): status is BacklinksBackfillJobStatus =>
  JOB_STATUSES.has(status);

export interface BackfillPageCounts {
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
