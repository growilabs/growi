import mongoose from 'mongoose';

import type { PageDocument, PageModel } from '~/server/models/page';
import { prisma } from '~/utils/prisma';

import {
  type BackfillNotIndexedCounts,
  type BacklinksBackfillJobState,
  BacklinksBackfillJobStatus,
  type BacklinksBackfillState,
} from '../../../interfaces/page-link-backfill';
import type { BackfillJobRow } from '../../models/parse-backfill-job-row';
import { toBacklinksIndexCoverage } from './panel-state';
import {
  type BackfillCoverage,
  backfillPageFilter,
  toBackfillCoverage,
} from './range';
import {
  countSkippedEntriesNotDone,
  type SkippedPageEntry,
} from './skipped-pages';
import { findWalkablePageRevisions } from './walkable-page-revisions';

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
  const { coverage, coveredSince } = toBacklinksIndexCoverage(job);
  return {
    status: job.status,
    stopRequested: job.stopRequested,
    processed: job.processed,
    runTotal: job.runTotal,
    skippedPages: job.skippedPages,
    coverage,
    coveredSince,
    completedAt: job.completedAt?.toISOString() ?? null,
    lastError: job.lastError,
    failedAttempts: job.failedAttempts,
    retryAt: job.retryAt?.toISOString() ?? null,
  };
};

/**
 * The job state with the page counts, as GET returns it.
 *
 * @throws when the stored status is not one the job writes
 */
export const toBacklinksBackfillState = (
  job: BackfillJobRow,
  counts: Pick<BacklinksBackfillState, 'notIncludedCount' | 'notIndexed'>,
): BacklinksBackfillState => ({
  ...toBacklinksBackfillJobState(job),
  ...counts,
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

// By the done rule, and only while an entry is recorded: design.md, "Counts shown to the admin".
const countNotIndexed = async (
  entries: readonly SkippedPageEntry[],
): Promise<BackfillNotIndexedCounts | null> =>
  entries.length === 0
    ? null
    : countSkippedEntriesNotDone(
        entries,
        await findWalkablePageRevisions(entries.map((entry) => entry.pageId)),
      );

/**
 * The job state with the page counts, as GET returns it; recreates the job document idle if it
 * is missing, as the admin commands do.
 */
export const readBacklinksBackfillState =
  async (): Promise<BacklinksBackfillState> => {
    const jobs = prisma.pagelinkbackfilljobs;
    await jobs.ensureExists();
    const job = await jobs.findFirst({});
    if (job == null) throw new Error('backfill job document is missing');
    const [notIncludedCount, notIndexed] = await Promise.all([
      countNotIncluded(toBackfillCoverage(job.coverage, job.coveredSince)),
      countNotIndexed(job.skippedPageEntries),
    ]);
    return toBacklinksBackfillState(job, { notIncludedCount, notIndexed });
  };
