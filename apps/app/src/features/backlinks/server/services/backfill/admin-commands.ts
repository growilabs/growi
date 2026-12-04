import { prisma } from '~/utils/prisma';

import type { BackfillScope } from '../../../interfaces/backfill-start-request';
import type { BackfillJobRow } from '../../models/parse-backfill-job-row';

// The admin's commands on the backfill job. Each recreates a missing job document first
// (design.md, "If the document goes missing") and reports its outcome as data; the route maps it
// to a response and records the audit activity.

export type StartBackfillResult =
  | { readonly kind: 'requested'; readonly job: BackfillJobRow }
  | { readonly kind: 'already_complete' }
  | { readonly kind: 'run_active' };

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
    // Read after the refusal only to name its reason; the write's filter was the check. Coverage
    // never leaves `all` while the document exists, so a change in between can only report a run
    // that has just completed as complete.
    const current = await jobs.findFirst({});
    return current?.coverage === 'all'
      ? { kind: 'already_complete' }
      : { kind: 'run_active' };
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
