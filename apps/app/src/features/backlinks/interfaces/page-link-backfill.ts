/** The kinds of `requestedScope` an administrator can start the backfill with. */
export const BackfillScopeKind = {
  ALL: 'all',
  MAX_PAGES: 'maxPages',
  SINCE: 'since',
  /** The pages recorded in `skippedPageEntries`, not a date range. */
  SKIPPED: 'skipped',
} as const;
export type BackfillScopeKind =
  (typeof BackfillScopeKind)[keyof typeof BackfillScopeKind];

/** Why a run skipped a page, as recorded in a `skippedPageEntries` entry. */
export const BackfillSkipReason = {
  /** The body is over the size cap, so it was not parsed. */
  OVER_CAP: 'over_cap',
  /** Every attempt failed. */
  FAILED: 'failed',
} as const;
export type BackfillSkipReason =
  (typeof BackfillSkipReason)[keyof typeof BackfillSkipReason];

/**
 * The wait before the poll retries a failed run, by the number of failures in a row; its length
 * is the cap, after which the job is left for the admin (design.md, "Failed run"). Here rather
 * than with the other pacing values because the admin settings show the cap.
 */
export const BACKFILL_RETRY_DELAYS_MS: readonly number[] = [
  5 * 60_000,
  15 * 60_000,
  30 * 60_000,
];

/**
 * How many `over_cap` pages one run over skipped pages indexes at most. Here rather than with the
 * walk because the admin settings show it.
 */
export const OVER_CAP_PAGES_PER_RUN = 100;

interface BackfillProgressCounts {
  readonly processed: number;
  readonly runTotal: number;
  readonly skippedPages: number;
}

/**
 * Payload of `SocketEventName.BacklinksBackfillProgress` on the admin channel. A completion
 * carries the coverage written with it, so no reader pairs `complete` with the coverage from
 * before the run.
 */
export type BacklinksBackfillProgressData =
  | (BackfillProgressCounts & {
      readonly status:
        | typeof BacklinksBackfillJobStatus.RUNNING
        | typeof BacklinksBackfillJobStatus.STOPPED;
    })
  | (BackfillProgressCounts & {
      readonly status: typeof BacklinksBackfillJobStatus.COMPLETE;
    } & Pick<
        BacklinksBackfillJobState,
        'coverage' | 'coveredSince' | 'completedAt'
      >);

/** The statuses of the backfill job document; the only place they are spelled out. */
export const BacklinksBackfillJobStatus = {
  IDLE: 'idle',
  REQUESTED: 'requested',
  RUNNING: 'running',
  STOPPED: 'stopped',
  COMPLETE: 'complete',
  FAILED: 'failed',
} as const;
export type BacklinksBackfillJobStatus =
  (typeof BacklinksBackfillJobStatus)[keyof typeof BacklinksBackfillJobStatus];

/** Which admin command wrote a pending request, as stored in `requestType`. */
export const BackfillRequestType = {
  START: 'start',
  RESUME: 'resume',
} as const;
export type BackfillRequestType =
  (typeof BackfillRequestType)[keyof typeof BackfillRequestType];

/**
 * The job document as the admin sees it; dates are ISO 8601 strings. Start, Stop and Resume
 * return this, read from their own write.
 */
export interface BacklinksBackfillJobState {
  readonly status: BacklinksBackfillJobStatus;
  readonly stopRequested: boolean;
  /** Pages of the current or last run walked so far, skipped ones included. */
  readonly processed: number;
  /** Pages in the run's range, counted at its first claim; null before that. */
  readonly runTotal: number | null;
  readonly skippedPages: number;
  readonly coverage: 'none' | 'partial' | 'all';
  /** Set exactly when `coverage` is `partial`. */
  readonly coveredSince: string | null;
  readonly completedAt: string | null;
  readonly lastError: string | null;
  /** Failures in a row with no progress between them. */
  readonly failedAttempts: number;
  /** When a failed run is retried on its own; null when no retry is due. */
  readonly retryAt: string | null;
}

/** The recorded skipped pages not done yet, by the done rule. */
export interface BackfillNotIndexedCounts {
  readonly count: number;
  /** Of `count`, the pages skipped for their size. */
  readonly overCapCount: number;
}

/**
 * The job state with the page counts, which only GET computes (design.md, "Counts shown to the
 * admin").
 */
export interface BacklinksBackfillState extends BacklinksBackfillJobState {
  /**
   * Pages the walk scans that a partial coverage does not include yet, counted on read; null
   * unless coverage is `partial`. The client's cached copy is also null after a run changes the
   * partial coverage, until the next GET.
   */
  readonly notIncludedCount: number | null;
  /**
   * Skipped pages not indexed yet, the recorded entries not done, counted on read; null while
   * no entry is recorded, 0s once every recorded one is done. The client's cached copy can be
   * a lower bound after a run that skipped pages completes, until the next GET.
   */
  readonly notIndexed: BackfillNotIndexedCounts | null;
}
