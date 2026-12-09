import type { Types } from 'mongoose';

import { prisma } from '~/utils/prisma';

import {
  type BackfillProgress,
  NO_SKIPPED_ENTRY_CHANGES,
  type SkippedEntriesMerge,
  type SkippedPageRecord,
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
  readonly entries: SkippedEntriesMerge;
  readonly workMs: number;
}

// The walk visits each page once between checkpoints, so a page is never in both lists.
const withEntryRemoved = (
  entries: SkippedEntriesMerge,
  pageId: string,
): SkippedEntriesMerge => ({
  ...entries,
  removedPageIds: [...entries.removedPageIds, pageId],
});

const withEntryRecorded = (
  entries: SkippedEntriesMerge,
  record: SkippedPageRecord,
): SkippedEntriesMerge => ({
  ...entries,
  recorded: [...entries.recorded, record],
});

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
  entries: SkippedEntriesMerge,
): Promise<PageStep> => {
  const pageId = page._id.toString();
  const treatment = plan.treat(page);
  if (treatment.kind === 'done') {
    return {
      outcome: 'indexed',
      entries: withEntryRemoved(entries, pageId),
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
        entries: withEntryRemoved(entries, pageId),
        workMs: result.workMs,
      }
    : {
        outcome: 'skipped',
        entries: withEntryRecorded(entries, {
          pageId,
          revisionId: page.revision?.toString() ?? null,
          reason: result.reason,
        }),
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
  let entries = NO_SKIPPED_ENTRY_CHANGES;

  // Built at the first page: the resolver reads every page's path, which a run with nothing to
  // walk (a covered scope, an empty work set) should not pay for.
  let ctx: BackfillPageContext | undefined;
  const pageContext = async (): Promise<BackfillPageContext> => {
    ctx ??= {
      resolve: await loadBackfillLinkResolver(),
      siteUrl: deps.getSiteUrl(),
      maxBodyBytes: deps.pacing.maxBodyKiB * 1024,
      now: deps.now,
      sleep: deps.sleep,
    };
    return ctx;
  };

  for (;;) {
    // Keyset batches rather than one long-lived cursor: the rests between pages could otherwise
    // outlast the server's idle cursor timeout.
    // biome-ignore lint/performance/noAwaitInLoops: the walk is sequential and paced by design
    const batch = await plan.fetchBatch(progress.progressMarker);
    if (batch.length === 0) {
      return { end: 'exhausted', progress, entries };
    }
    const pageCtx = await pageContext();

    for (const page of batch) {
      // biome-ignore lint/performance/noAwaitInLoops: one page at a time is the throttle
      const step = await walkPage(page, plan, pageCtx, entries);
      progress = advance(progress, page._id, step.outcome);
      entries = step.entries;
      pagesSinceCheckpoint += 1;

      if (
        pagesSinceCheckpoint >= BACKFILL_CHECKPOINT_EVERY_PAGES ||
        deps.now() - lastCheckpointAt >= BACKFILL_CHECKPOINT_INTERVAL_MS
      ) {
        const reply = await jobs.checkpoint(owner, progress, entries, {
          leaseMs: deps.leaseMs,
        });
        if (reply == null) {
          return {
            end: 'refused',
            progress,
            entries: NO_SKIPPED_ENTRY_CHANGES,
          };
        }
        entries = NO_SKIPPED_ENTRY_CHANGES;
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
