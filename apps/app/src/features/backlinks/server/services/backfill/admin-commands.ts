import type { pagelinkbackfilljobs } from '~/generated/prisma/client';
import { prisma } from '~/utils/prisma';

import type { BackfillScope } from '../../../interfaces/backfill-start-request';
import { BackfillScopeKind } from '../../../interfaces/page-link-backfill';
import type { BackfillJobRow } from '../../models/parse-backfill-job-row';

// The admin's commands on the backfill job. Each recreates a missing job document first
// (design.md, "If the document goes missing") and reports its outcome as data; the route maps it
// to a response and records the audit activity.

export type StartBackfillResult =
  | { readonly kind: 'requested'; readonly job: BackfillJobRow }
  | { readonly kind: 'already_complete' }
  | { readonly kind: 'no_skipped_pages' }
  | { readonly kind: 'run_active' };

type StartRefusal = Exclude<StartBackfillResult, { kind: 'requested' }>;

/**
 * Names why the write refused a start, from the document read after it; the write's filter was
 * the check. Run activity can change either way in between, so the reason is read off the field
 * the scope's other refusal depends on, which changes only in a known direction:
 * - coverage never leaves `all` while the document exists, so a date scope that finds it below
 *   `all` was refused for an active run; one that finds `all` is refused as complete, which a
 *   retry would also be told, even while a run over skipped pages is active at `all`.
 * - only a running loop writes the entries, so a run over skipped pages that finds some was
 *   refused for an active run, or one ran in between; one that finds none would be refused for
 *   that on a retry.
 */
const toStartRefusal = (
  scope: BackfillScope,
  current: Pick<pagelinkbackfilljobs, 'coverage' | 'skippedPageEntries'> | null,
): StartRefusal => {
  if (scope.kind === BackfillScopeKind.SKIPPED) {
    return (current?.skippedPageEntries.length ?? 0) === 0
      ? { kind: 'no_skipped_pages' }
      : { kind: 'run_active' };
  }
  return current?.coverage === 'all'
    ? { kind: 'already_complete' }
    : { kind: 'run_active' };
};

export type StopBackfillResult =
  | { readonly kind: 'stopped'; readonly job: BackfillJobRow }
  | { readonly kind: 'not_stoppable' };

export type ResumeBackfillResult =
  | { readonly kind: 'requested'; readonly job: BackfillJobRow }
  | { readonly kind: 'not_resumable' };

/** Starts the poll in this process and claims at once; must not wait for the run. */
export type ClaimBackfillNow = () => void;

/** Request a new run over `scope`, and claim it at once when the request is written. */
export const startBackfill = async (
  scope: BackfillScope,
  claimNow: ClaimBackfillNow,
): Promise<StartBackfillResult> => {
  const jobs = prisma.pagelinkbackfilljobs;
  await jobs.ensureExists();
  const job = await jobs.requestStart(scope);
  if (job == null) {
    const current = await jobs.findFirst({
      select: { coverage: true, skippedPageEntries: true },
    });
    return toStartRefusal(scope, current);
  }
  claimNow();
  return { kind: 'requested', job };
};

export const stopBackfill = async (): Promise<StopBackfillResult> => {
  const jobs = prisma.pagelinkbackfilljobs;
  await jobs.ensureExists();
  const job = await jobs.requestStop();
  return job == null ? { kind: 'not_stoppable' } : { kind: 'stopped', job };
};

/** Request a stopped or failed run again, and claim it at once when the request is written. */
export const resumeBackfill = async (
  claimNow: ClaimBackfillNow,
): Promise<ResumeBackfillResult> => {
  const jobs = prisma.pagelinkbackfilljobs;
  await jobs.ensureExists();
  const job = await jobs.requestResume();
  if (job == null) return { kind: 'not_resumable' };
  claimNow();
  return { kind: 'requested', job };
};
