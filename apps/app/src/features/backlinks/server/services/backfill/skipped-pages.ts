import { BackfillSkipReason } from '../../../interfaces/page-link-backfill';
import type {
  SkippedEntriesMerge,
  SkippedPageRecord,
} from '../../models/page-link-backfill-job';

// The rules over `skippedPageEntries` (design.md, "Skipped pages and the run over them"). Ids are
// hex strings throughout, so a Set or Map lookup compares values, not ObjectId references.

export interface SkippedPageEntry {
  readonly pageId: string;
  readonly revisionId: string | null;
  readonly reason: string;
  readonly skippedAt: Date;
}

/**
 * The current revision of each entry page the walk would scan (`BACKFILL_PAGE_CONDITION`),
 * by page id; a page that is gone, trashed or empty is absent.
 */
export type WalkablePageRevisions = ReadonlyMap<string, string | null>;

/** How many `over_cap` pages one run over skipped pages indexes at most. */
export const OVER_CAP_PAGES_PER_RUN = 100;

/**
 * The done rule: an entry is done when its page is no longer walkable, or has a revision other
 * than the one it was skipped at (its body was saved since, and the live path indexed it).
 *
 * @param walkableRevision the page's current revision, or undefined when it is not walkable
 */
export const isSkippedEntryDone = (
  entry: Pick<SkippedPageEntry, 'revisionId'>,
  walkableRevision: string | null | undefined,
): boolean =>
  walkableRevision === undefined || walkableRevision !== entry.revisionId;

const bySkippedAt = (a: SkippedPageEntry, b: SkippedPageEntry): number =>
  a.skippedAt.getTime() - b.skippedAt.getTime();

const byPageId = (a: SkippedPageEntry, b: SkippedPageEntry): number =>
  a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0;

const isWithinOverCapBound = (
  entry: SkippedPageEntry,
  overCapUntil: Date | null,
): boolean =>
  entry.reason === BackfillSkipReason.OVER_CAP &&
  overCapUntil != null &&
  entry.skippedAt.getTime() <= overCapUntil.getTime();

export interface SkippedRunPlan {
  /** Entries to drop at the first claim. */
  readonly donePageIds: readonly string[];
  /** The `skippedAt` of the newest `over_cap` entry the run takes; null for none. */
  readonly overCapUntil: Date | null;
  readonly runTotal: number;
}

/** The first claim of a run over skipped pages, from the entries and their pages' state. */
export const planSkippedRun = (
  entries: readonly SkippedPageEntry[],
  walkable: WalkablePageRevisions,
  ignoreSizeCap: boolean,
): SkippedRunPlan => {
  const isDone = (entry: SkippedPageEntry) =>
    isSkippedEntryDone(entry, walkable.get(entry.pageId));
  const remaining = entries.filter((entry) => !isDone(entry));

  const overCap = remaining
    .filter((entry) => entry.reason === BackfillSkipReason.OVER_CAP)
    .sort(bySkippedAt);
  const lastTaken =
    overCap[Math.min(OVER_CAP_PAGES_PER_RUN, overCap.length) - 1];
  const overCapUntil = ignoreSizeCap ? (lastTaken?.skippedAt ?? null) : null;

  // Every entry predates the claim, so every remaining `failed` one is in the work set.
  const runTotal = remaining.filter(
    (entry) =>
      entry.reason === BackfillSkipReason.FAILED ||
      isWithinOverCapBound(entry, overCapUntil),
  ).length;

  return {
    donePageIds: entries.filter(isDone).map((entry) => entry.pageId),
    overCapUntil,
    runTotal,
  };
};

export interface SkippedRunFields {
  readonly skippedRunStartedAt: Date;
  readonly skippedRunOverCapUntil: Date | null;
}

/**
 * The entries a run over skipped pages walks, in the walk's page id order: the `failed` ones
 * recorded before the run started, and the `over_cap` ones up to the bound. A page the run skips
 * again gets a later `skippedAt`, so a resume recomputing the set leaves it out.
 */
export const skippedRunWorkSet = (
  entries: readonly SkippedPageEntry[],
  { skippedRunStartedAt, skippedRunOverCapUntil }: SkippedRunFields,
): SkippedPageEntry[] =>
  entries
    .filter(
      (entry) =>
        (entry.reason === BackfillSkipReason.FAILED &&
          entry.skippedAt.getTime() < skippedRunStartedAt.getTime()) ||
        isWithinOverCapBound(entry, skippedRunOverCapUntil),
    )
    .sort(byPageId);

/** The outcome of each page walked since the last checkpoint, by page id. */
export type SkippedPageChanges = ReadonlyMap<string, SkippedPageRecord | null>;

export const NO_SKIPPED_PAGE_CHANGES: SkippedPageChanges = new Map();

const withChange = (
  changes: SkippedPageChanges,
  pageId: string,
  change: SkippedPageRecord | null,
): SkippedPageChanges => {
  const next = new Map(changes);
  // Re-inserted, so a later outcome also takes the later place in walk order.
  next.delete(pageId);
  next.set(pageId, change);
  return next;
};

/** A page indexed, or found done, removes its entry. */
export const withPageIndexed = (
  changes: SkippedPageChanges,
  pageId: string,
): SkippedPageChanges => withChange(changes, pageId, null);

/** A page skipped adds its entry, or replaces the one it has. */
export const withPageSkipped = (
  changes: SkippedPageChanges,
  pageId: string,
  revisionId: string | null,
  reason: BackfillSkipReason,
): SkippedPageChanges =>
  withChange(changes, pageId, { pageId, revisionId, reason });

export const toSkippedEntriesMerge = (
  changes: SkippedPageChanges,
): SkippedEntriesMerge => {
  const all = [...changes];
  return {
    removedPageIds: all
      .filter(([, record]) => record == null)
      .map(([pageId]) => pageId),
    recorded: all.flatMap(([, record]) => (record != null ? [record] : [])),
  };
};
