import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import {
  BACKFILL_RETRY_DELAYS_MS,
  type BacklinksBackfillProgressData,
} from '../../../interfaces/page-link-backfill';
import type { BackfillProgress } from '../../models/page-link-backfill-job';
import { parseStoredScope } from '../../models/stored-backfill-scope';
import { toBacklinksBackfillJobState } from './admin-state';
import { beginRun, planFromJob } from './run-plan';
import { type BackfillWalkDeps, walk } from './walk';

const logger = loggerFactory('growi:features:backlinks:backfill:run');

export interface BackfillRunDeps extends BackfillWalkDeps {
  readonly emitProgress: (data: BacklinksBackfillProgressData) => void;
}

type RunEnd = 'complete' | 'stopped' | 'refused';

/**
 * One run of a claimed job: fix what it walks at the first claim (a date scope's range, or the
 * work set of a run over skipped pages), walk it in `_id` order after the saved marker,
 * checkpoint, and end it as complete or stopped.
 *
 * Ending on a refused write touches nothing (another instance owns the job now, or the document
 * is gone and is recreated idle); an error ends the run as `failed`, with a retry scheduled
 * unless the failures in a row have reached the cap.
 */
export const runClaimedBackfill = async (
  owner: string,
  deps: BackfillRunDeps,
): Promise<void> => {
  try {
    const end = await runToEnd(owner, deps);
    if (end === 'refused') await onRefused(owner);
  } catch (err) {
    logger.error({ err, owner }, 'backlinks backfill run failed');
    const recorded = await prisma.pagelinkbackfilljobs.finishFailed(
      owner,
      err instanceof Error ? err.message : String(err),
      { retryDelaysMs: BACKFILL_RETRY_DELAYS_MS },
    );
    if (!recorded) await onRefused(owner);
  }
};

const onRefused = async (owner: string): Promise<void> => {
  logger.warn(
    { owner },
    'backlinks backfill lost its claim on the job; stopping without writing',
  );
  // A no-op on a document that still exists; recreates a deleted one idle.
  await prisma.pagelinkbackfilljobs.ensureExists();
};

const progressCounts = (progress: BackfillProgress) => ({
  processed: progress.processed,
  skippedPages: progress.skippedPages,
});

const readOwnJob = async (owner: string) => {
  const job = await prisma.pagelinkbackfilljobs.findFirst({});
  return job != null && job.claimedBy === owner ? job : null;
};

const runToEnd = async (
  owner: string,
  deps: BackfillRunDeps,
): Promise<RunEnd> => {
  const jobs = prisma.pagelinkbackfilljobs;
  const claimed = await readOwnJob(owner);
  if (claimed == null) return 'refused';
  const scope = parseStoredScope(claimed.requestedScope);

  // `runTotal` is written once, at the first claim, so it tells a new run from a resume. Either
  // way the plan is read from the document, so a resume walks what the first claim fixed.
  let job = claimed;
  if (job.runTotal == null) {
    if (!(await beginRun(owner, scope, job, deps.leaseMs))) return 'refused';
    const started = await readOwnJob(owner);
    if (started == null) return 'refused';
    job = started;
  }
  const { runTotal } = job;
  if (runTotal == null) throw new Error('backfill run has no runTotal');
  const plan = planFromJob(
    scope,
    { ...job, runTotal },
    deps.pacing.maxBodyKiB * 1024,
  );

  const emit = (status: 'running' | 'stopped', progress: BackfillProgress) =>
    deps.emitProgress({
      status,
      runTotal: plan.runTotal,
      ...progressCounts(progress),
    });
  emit('running', plan.progress);

  const { end, progress, entries } = await walk(owner, plan, deps, {
    onCheckpoint: (saved) => emit('running', saved),
  });
  if (end === 'refused') return 'refused';
  if (end === 'stopped') {
    emit('stopped', progress);
    return 'stopped';
  }

  const completed = await jobs.finishComplete(
    owner,
    progress,
    entries,
    plan.completion,
  );
  if (completed == null) return 'refused';
  const { coverage, coveredSince, completedAt } =
    toBacklinksBackfillJobState(completed);
  deps.emitProgress({
    status: 'complete',
    runTotal: plan.runTotal,
    ...progressCounts(progress),
    coverage,
    coveredSince,
    completedAt,
  });
  logger.info(
    { ...progressCounts(progress), runTotal: plan.runTotal },
    'backlinks backfill run complete',
  );
  return 'complete';
};
