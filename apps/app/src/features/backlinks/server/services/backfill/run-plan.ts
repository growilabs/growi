import mongoose from 'mongoose';

import type { pagelinkbackfilljobs } from '~/generated/prisma/client';
import type { PageDocument, PageModel } from '~/server/models/page';
import { prisma } from '~/utils/prisma';

import type { BackfillScope } from '../../../interfaces/backfill-start-request';
import {
  BackfillScopeKind,
  BackfillSkipReason,
} from '../../../interfaces/page-link-backfill';
import type {
  BackfillCompletion,
  BackfillProgress,
} from '../../models/page-link-backfill-job';
import type { BackfillPageRow } from './page';
import {
  BACKFILL_PAGE_CONDITION,
  backfillPageFilter,
  coverageAfterRun,
  runRangeFor,
  toBackfillCoverage,
  type UpdatedAtRange,
} from './range';
import {
  isSkippedEntryDone,
  planSkippedRun,
  type SkippedPageEntry,
  skippedRunWorkSet,
  type WalkablePageRevisions,
} from './skipped-pages';

/** Pages fetched per keyset query; only `_id`, `path` and `revision` are read. */
const WALK_BATCH_SIZE = 100;

/** How the walk treats a page before indexing it. */
export type PageTreatment =
  /** Its entry is done: remove it without parsing. */
  | { readonly kind: 'done' }
  | { readonly kind: 'index'; readonly maxBodyBytes: number };

/** What a run walks and how it ends, fixed at its first claim. */
export interface RunPlan {
  readonly runTotal: number;
  /** Where the walk continues from: nothing on a new run, the last checkpoint on a resume. */
  readonly progress: BackfillProgress;
  /** The next pages after `after` in `_id` order; none once the walk is exhausted. */
  readonly fetchBatch: (after: string | null) => Promise<BackfillPageRow[]>;
  readonly treat: (page: BackfillPageRow) => PageTreatment;
  readonly completion: BackfillCompletion;
}

type DateScope = Exclude<BackfillScope, { kind: 'skipped' }>;

const getPageModel = () => mongoose.model<PageDocument, PageModel>('Page');

const hex = (id: { toString(): string } | null | undefined): string | null =>
  id != null ? id.toString() : null;

/** The scope's `updatedAt` lower bound; null when the scope reaches the oldest page. */
const resolveRunCutoff = async (scope: DateScope): Promise<Date | null> => {
  switch (scope.kind) {
    case BackfillScopeKind.ALL:
      return null;
    case BackfillScopeKind.SINCE:
      return scope.since;
    case BackfillScopeKind.MAX_PAGES: {
      // Fewer pages than N means the scope is every page, so the run can end with coverage `all`.
      const nth = await getPageModel()
        .findOne(BACKFILL_PAGE_CONDITION)
        .sort({ updatedAt: -1 })
        .skip(scope.maxPages - 1)
        .select({ updatedAt: 1 })
        .lean<{ updatedAt: Date }>();
      return nth?.updatedAt ?? null;
    }
  }
};

/** The current revision of each given page the walk would scan, by page id. */
const findWalkableRevisions = async (
  pageIds: readonly string[],
): Promise<WalkablePageRevisions> => {
  if (pageIds.length === 0) return new Map();
  const pages = await getPageModel()
    .find({ ...BACKFILL_PAGE_CONDITION, _id: { $in: pageIds } })
    .select({ _id: 1, revision: 1 })
    .lean<Pick<BackfillPageRow, '_id' | 'revision'>[]>();
  return new Map(
    pages.map((page) => [page._id.toString(), hex(page.revision)]),
  );
};

/**
 * The first claim of a run, written in one fenced write. A date scope resolves to its cutoff and
 * counts the pages in range; a run over skipped pages drops the done entries and fixes its work
 * set instead.
 *
 * @returns false when the claim was lost before the write
 */
export const beginRun = async (
  owner: string,
  scope: BackfillScope,
  job: pagelinkbackfilljobs,
  leaseMs: number,
): Promise<boolean> => {
  const jobs = prisma.pagelinkbackfilljobs;
  if (scope.kind === BackfillScopeKind.SKIPPED) {
    const entries = job.skippedPageEntries;
    const walkable = await findWalkableRevisions(
      entries.map((entry) => entry.pageId),
    );
    const plan = planSkippedRun(entries, walkable, scope.ignoreSizeCap);
    return jobs.startRun(owner, { kind: 'skipped', ...plan }, { leaseMs });
  }

  const coverage = toBackfillCoverage(job.coverage, job.coveredSince);
  const runCutoff = await resolveRunCutoff(scope);
  const range = runRangeFor(runCutoff, coverage);
  const runTotal =
    range == null
      ? 0
      : await getPageModel().countDocuments(backfillPageFilter(range));
  return jobs.startRun(
    owner,
    { kind: 'range', runCutoff, runTotal },
    { leaseMs },
  );
};

const NO_PAGES = async (): Promise<BackfillPageRow[]> => [];

const findPages = (
  filter: Record<string, unknown>,
): Promise<BackfillPageRow[]> =>
  getPageModel()
    .find(filter)
    .sort({ _id: 1 })
    .limit(WALK_BATCH_SIZE)
    .select({ _id: 1, path: 1, revision: 1 })
    .lean<BackfillPageRow[]>()
    .exec();

const afterMarker = (after: string | null) =>
  after != null ? { _id: { $gt: new mongoose.Types.ObjectId(after) } } : {};

const rangeBatches =
  (range: UpdatedAtRange) =>
  (after: string | null): Promise<BackfillPageRow[]> =>
    findPages({ ...backfillPageFilter(range), ...afterMarker(after) });

/** Index of the first id after `after` in ascending `ids`. */
const firstIndexAfter = (ids: readonly string[], after: string | null) => {
  if (after == null) return 0;
  let low = 0;
  let high = ids.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (ids[mid] <= after) low = mid + 1;
    else high = mid;
  }
  return low;
};

/**
 * Batches over the work set's ids. The ids are taken a batch at a time, so an id whose page has
 * gone is passed over rather than ending the walk early.
 */
const workSetBatches =
  (ids: readonly string[]) =>
  async (after: string | null): Promise<BackfillPageRow[]> => {
    for (
      let start = firstIndexAfter(ids, after);
      start < ids.length;
      start += WALK_BATCH_SIZE
    ) {
      const chunk = ids.slice(start, start + WALK_BATCH_SIZE);
      // biome-ignore lint/performance/noAwaitInLoops: the next chunk is read only if this one is empty
      const pages = await findPages({
        ...BACKFILL_PAGE_CONDITION,
        _id: { $in: chunk },
      });
      if (pages.length > 0) return pages;
    }
    return [];
  };

const skippedRunPlan = (
  job: pagelinkbackfilljobs,
  base: Pick<RunPlan, 'runTotal' | 'progress'>,
  maxBodyBytes: number,
): RunPlan => {
  if (job.skippedRunStartedAt == null) {
    throw new Error('run over skipped pages has no skippedRunStartedAt');
  }
  const workSet = skippedRunWorkSet(job.skippedPageEntries, {
    skippedRunStartedAt: job.skippedRunStartedAt,
    skippedRunOverCapUntil: job.skippedRunOverCapUntil,
  });
  const entryOf = new Map<string, SkippedPageEntry>(
    workSet.map((entry) => [entry.pageId, entry]),
  );
  return {
    ...base,
    fetchBatch: workSetBatches(workSet.map((entry) => entry.pageId)),
    treat: (page) => {
      const entry = entryOf.get(page._id.toString());
      if (entry != null && isSkippedEntryDone(entry, hex(page.revision))) {
        return { kind: 'done' };
      }
      // An `over_cap` entry is in the work set only when the run ignores the cap.
      return {
        kind: 'index',
        maxBodyBytes:
          entry?.reason === BackfillSkipReason.OVER_CAP
            ? Number.POSITIVE_INFINITY
            : maxBodyBytes,
      };
    },
    completion: { kind: 'skipped' },
  };
};

const rangeRunPlan = (
  job: pagelinkbackfilljobs,
  base: Pick<RunPlan, 'runTotal' | 'progress'>,
  maxBodyBytes: number,
): RunPlan => {
  const coverage = toBackfillCoverage(job.coverage, job.coveredSince);
  const range = runRangeFor(job.runCutoff, coverage);
  return {
    ...base,
    fetchBatch: range == null ? NO_PAGES : rangeBatches(range),
    treat: () => ({ kind: 'index', maxBodyBytes }),
    completion: { kind: 'range', ...coverageAfterRun(job.runCutoff, coverage) },
  };
};

/**
 * The plan of a run whose first claim is written: read back from the job document alone, so a
 * new run and a resume (after Resume, a crash, a lapsed lease or a failure) walk the same pages.
 */
export const planFromJob = (
  scope: BackfillScope,
  job: pagelinkbackfilljobs & { readonly runTotal: number },
  maxBodyBytes: number,
): RunPlan => {
  const base = {
    runTotal: job.runTotal,
    progress: {
      progressMarker: job.progressMarker,
      processed: job.processed,
      skippedPages: job.skippedPages,
    },
  };
  return scope.kind === BackfillScopeKind.SKIPPED
    ? skippedRunPlan(job, base, maxBodyBytes)
    : rangeRunPlan(job, base, maxBodyBytes);
};
