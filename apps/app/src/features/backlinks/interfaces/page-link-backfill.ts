/** The kinds of `requestedScope` an administrator can start the backfill with. */
export const BackfillScopeKind = {
  ALL: 'all',
  MAX_PAGES: 'maxPages',
  SINCE: 'since',
} as const;
export type BackfillScopeKind =
  (typeof BackfillScopeKind)[keyof typeof BackfillScopeKind];

/** Payload of `SocketEventName.BacklinksBackfillProgress` on the admin channel. */
export interface BacklinksBackfillProgressData {
  readonly status:
    | typeof BacklinksBackfillJobStatus.RUNNING
    | typeof BacklinksBackfillJobStatus.STOPPED
    | typeof BacklinksBackfillJobStatus.COMPLETE;
  readonly processed: number;
  readonly runTotal: number;
  readonly skippedPages: number;
}

/** A start scope, generic over how its date travels: a string on the wire, a Date once parsed. */
export type BackfillScopeOf<TDate> =
  | { readonly kind: typeof BackfillScopeKind.ALL }
  | {
      readonly kind: typeof BackfillScopeKind.MAX_PAGES;
      readonly maxPages: number;
    }
  | { readonly kind: typeof BackfillScopeKind.SINCE; readonly since: TDate };

/**
 * Body of `POST /_api/v3/backlinks-backfill/start`: the scope of the run to request; `since` is
 * ISO 8601 and not in the future.
 */
export type BacklinksBackfillStartRequest = BackfillScopeOf<string>;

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

/** The job state with its page counts, which only GET computes. */
export interface BacklinksBackfillState extends BacklinksBackfillJobState {
  /** Pages the walk scans that the coverage does not include yet; computed on read. */
  readonly notIncludedCount: number;
  /** Pages the walk scans (neither trashed nor empty); computed on read. */
  readonly totalPageCount: number;
}
