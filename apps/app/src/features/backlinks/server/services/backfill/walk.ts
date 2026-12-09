import type { Types } from 'mongoose';

import { prisma } from '~/utils/prisma';

import {
  type BackfillProgress,
  NO_SKIPPED_ENTRY_CHANGES,
  type SkippedEntriesMerge,
} from '../../models/page-link-backfill-job';
import { loadBackfillLinkResolver } from './link-resolver';
import {
  BACKFILL_CHECKPOINT_EVERY_PAGES,
  BACKFILL_CHECKPOINT_INTERVAL_MS,
  type BackfillPacing,
  restAfterBackfillPageMs,
} from './pacing';
import {
  type BackfillPageContext,
  type BackfillPageRow,
  backfillPage,
} from './page';
import type { RunPlan } from './run-plan';
import {
  NO_SKIPPED_PAGE_CHANGES,
  type SkippedPageChanges,
  toSkippedEntriesMerge,
  withPageIndexed,
  withPageSkipped,
} from './skipped-pages';

export interface BackfillWalkDeps {
  readonly pacing: BackfillPacing;
  readonly leaseMs: number;
  readonly getSiteUrl: () => string | undefined;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

type WalkEnd = 'exhausted' | 'stopped' | 'refused';

export interface WalkResult {
  readonly end: WalkEnd;
  /** The progress past the last page walked, saved or not: complete saves it. */
  readonly progress: BackfillProgress;
  /** The entry changes not saved yet: complete saves them. */
  readonly entries: SkippedEntriesMerge;
}

interface PageStep {
  readonly outcome: 'indexed' | 'skipped';
  readonly changes: SkippedPageChanges;
  readonly workMs: number;
}

const advance = (
  progress: BackfillProgress,
  pageId: Types.ObjectId,
  outcome: PageStep['outcome'],
): BackfillProgress => ({
  progressMarker: pageId.toString(),
  processed: progress.processed + 1,
  skippedPages: progress.skippedPages + (outcome === 'skipped' ? 1 : 0),
});

const walkPage = async (
  page: BackfillPageRow,
  plan: Pick<RunPlan, 'treat'>,
  ctx: BackfillPageContext,
  changes: SkippedPageChanges,
): Promise<PageStep> => {
  const pageId = page._id.toString();
  const treatment = plan.treat(page);
  if (treatment.kind === 'done') {
    return {
      outcome: 'indexed',
      changes: withPageIndexed(changes, pageId),
      workMs: 0,
    };
  }
  const result = await backfillPage(page, {
    ...ctx,
    maxBodyBytes: treatment.maxBodyBytes,
  });
  return result.outcome === 'indexed'
    ? {
        outcome: 'indexed',
        changes: withPageIndexed(changes, pageId),
        workMs: result.workMs,
      }
    : {
        outcome: 'skipped',
        changes: withPageSkipped(
          changes,
          pageId,
          page.revision?.toString() ?? null,
          result.reason,
        ),
        workMs: result.workMs,
      };
};

/**
 * Walks the plan's pages after the saved progress, one at a time with a rest after each, and
 * checkpoints the progress and the entry changes every N pages or T ms.
 */
export const walk = async (
  owner: string,
  plan: Pick<RunPlan, 'progress' | 'fetchBatch' | 'treat'>,
  deps: BackfillWalkDeps,
  {
    onCheckpoint,
  }: { readonly onCheckpoint: (saved: BackfillProgress) => void },
): Promise<WalkResult> => {
  const jobs = prisma.pagelinkbackfilljobs;
  let lastCheckpointAt = deps.now();
  let pagesSinceCheckpoint = 0;
  let progress = plan.progress;
  let changes = NO_SKIPPED_PAGE_CHANGES;

  const ctx: BackfillPageContext = {
    resolve: await loadBackfillLinkResolver(),
    siteUrl: deps.getSiteUrl(),
    maxBodyBytes: deps.pacing.maxBodyKiB * 1024,
    now: deps.now,
    sleep: deps.sleep,
  };

  for (;;) {
    // Keyset batches rather than one long-lived cursor: the rests between pages could otherwise
    // outlast the server's idle cursor timeout.
    // biome-ignore lint/performance/noAwaitInLoops: the walk is sequential and paced by design
    const batch = await plan.fetchBatch(progress.progressMarker);
    if (batch.length === 0) {
      return {
        end: 'exhausted',
        progress,
        entries: toSkippedEntriesMerge(changes),
      };
    }

    for (const page of batch) {
      // biome-ignore lint/performance/noAwaitInLoops: one page at a time is the throttle
      const step = await walkPage(page, plan, ctx, changes);
      progress = advance(progress, page._id, step.outcome);
      changes = step.changes;
      pagesSinceCheckpoint += 1;

      if (
        pagesSinceCheckpoint >= BACKFILL_CHECKPOINT_EVERY_PAGES ||
        deps.now() - lastCheckpointAt >= BACKFILL_CHECKPOINT_INTERVAL_MS
      ) {
        const reply = await jobs.checkpoint(
          owner,
          progress,
          toSkippedEntriesMerge(changes),
          { leaseMs: deps.leaseMs },
        );
        if (reply == null) {
          return {
            end: 'refused',
            progress,
            entries: NO_SKIPPED_ENTRY_CHANGES,
          };
        }
        changes = NO_SKIPPED_PAGE_CHANGES;
        onCheckpoint(progress);
        if (reply.stopRequested) {
          const stopped = await jobs.finishStopped(owner, progress);
          return {
            end: stopped ? 'stopped' : 'refused',
            progress,
            entries: NO_SKIPPED_ENTRY_CHANGES,
          };
        }
        lastCheckpointAt = deps.now();
        pagesSinceCheckpoint = 0;
      }

      await deps.sleep(restAfterBackfillPageMs(step.workMs, deps.pacing));
    }
  }
};
