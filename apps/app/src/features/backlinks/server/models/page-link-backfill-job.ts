import type { Prisma, PrismaClient } from '~/generated/prisma/client';

import type { BackfillScope } from '../../interfaces/backfill-start-request';
import {
  BackfillRequestType,
  BackfillScopeKind,
  type BackfillSkipReason,
  BacklinksBackfillJobStatus as JobStatus,
} from '../../interfaces/page-link-backfill';
import {
  type BackfillJobRow,
  parseBackfillJobRow,
} from './parse-backfill-job-row';
import { toStoredScope } from './stored-backfill-scope';
import { throwOnWriteErrors } from './throw-on-write-errors';

const COLLECTION = 'pagelinkbackfilljobs';

// The one control document is addressed by a fixed `_id`, so concurrent boots cannot create a
// second one and no unique index (and so no migration) is needed.
const JOB_ID = { $oid: '000000000000000000000001' };

export interface BackfillClaimOptions {
  /** How long the claim stays valid without a renewal. */
  readonly leaseMs: number;
}

/** Where the running loop is, as saved at a checkpoint and at every ending. */
export interface BackfillProgress {
  /** Hex `_id` of the last page whose rows are written; null before the first one. */
  readonly progressMarker: string | null;
  readonly processed: number;
  readonly skippedPages: number;
}

/** A page skipped since the last write, as the next fenced write records it. */
export interface SkippedPageRecord {
  readonly pageId: string;
  /** The page's revision when it was skipped. */
  readonly revisionId: string | null;
  readonly reason: BackfillSkipReason;
}

/**
 * The changes to `skippedPageEntries` since the last write, merged by `pageId`: an entry is
 * removed for each removed page, and added or replaced for each recorded one.
 */
export interface SkippedEntriesMerge {
  readonly removedPageIds: readonly string[];
  readonly recorded: readonly SkippedPageRecord[];
}

export const NO_SKIPPED_ENTRY_CHANGES: SkippedEntriesMerge = {
  removedPageIds: [],
  recorded: [],
};

/** The first claim of a run over a date range. */
export interface BackfillRangeRunStart {
  readonly kind: 'range';
  /** The `updatedAt` lower bound the scope resolved to; null for all pages. */
  readonly runCutoff: Date | null;
  readonly runTotal: number;
}

/** The first claim of a run over skipped pages: no cutoff, its work set fixed instead. */
export interface BackfillSkippedRunStart {
  readonly kind: 'skipped';
  readonly runTotal: number;
  /** Entries found done, dropped in the same write. */
  readonly donePageIds: readonly string[];
  /** The newest `over_cap` entry's `skippedAt` the run takes; null for none. */
  readonly overCapUntil: Date | null;
}

export type BackfillRunStart = BackfillRangeRunStart | BackfillSkippedRunStart;

export type BackfillCoverageRecord =
  | { readonly coverage: 'partial'; readonly coveredSince: Date }
  | { readonly coverage: 'all' };

/**
 * How a completed run settles coverage. A run over skipped pages leaves `coverage`,
 * `coveredSince` and `completedAt` as they are.
 */
export type BackfillCompletion =
  | ({ readonly kind: 'range' } & BackfillCoverageRecord)
  | { readonly kind: 'skipped' };

/** The checkpoint's view of the admin-owned fields, from the document it just wrote. */
export interface BackfillCheckpointReply {
  readonly stopRequested: boolean;
}

export interface BackfillFailureOptions {
  /**
   * The wait before each retry of a failed run, by the number of failures in a row; its length
   * is the cap. One more failure in a row leaves the job for the admin.
   */
  readonly retryDelaysMs: readonly number[];
}

const assertValidLeaseMs = (leaseMs: number): void => {
  if (!Number.isFinite(leaseMs) || leaseMs <= 0) {
    throw new Error('leaseMs value is invalid');
  }
};

const assertValidRetryDelays = (retryDelaysMs: readonly number[]): void => {
  if (!retryDelaysMs.every((ms) => Number.isFinite(ms) && ms > 0)) {
    throw new Error('retryDelaysMs value is invalid');
  }
};

// `findAndModify` with `new: true` hands back the document it wrote, or null when its filter
// matched nothing.
const toWrittenRow = (value: unknown): BackfillJobRow | null =>
  value == null ? null : parseBackfillJobRow(value);

const toOid = (hex: string | null) => (hex != null ? { $oid: hex } : null);
const toDate = (date: Date | null) =>
  date != null ? { $date: date.toISOString() } : null;

// Held by someone, with a lease not yet past; `tryClaim` takes a `running` job over exactly when
// this is false.
const HOLDS_LIVE_LEASE = {
  $and: [
    { $ne: ['$claimedBy', null] },
    { $not: [{ $lt: ['$leaseExpiresAt', '$$NOW'] }] },
  ],
};

const IS_RUNNING_WITH_LIVE_LEASE = {
  $and: [{ $eq: ['$status', JobStatus.RUNNING] }, HOLDS_LIVE_LEASE],
};

// A failed run the poll will retry on its own. In `$expr` null and a missing field sort before
// every date, so `$gt` null is the test for "set".
const IS_FAILED_WITH_RETRY_DUE = {
  $and: [{ $eq: ['$status', JobStatus.FAILED] }, { $gt: ['$retryAt', null] }],
};

const ENTRIES = { $ifNull: ['$skippedPageEntries', []] };

// The next `skippedAt`: the database clock, but always after every recorded entry and after the
// run's start, so entries never tie (taking "the 100 oldest" is exact) and an entry recorded by
// a run over skipped pages always sorts after that run's `skippedRunStartedAt`.
const nextSkippedAt = (offsetMs: number | string) => ({
  $add: [
    {
      $max: [
        '$$NOW',
        { $add: [{ $max: '$skippedPageEntries.skippedAt' }, 1] },
        { $add: ['$skippedRunStartedAt', 1] },
      ],
    },
    offsetMs,
  ],
});

const withoutEntriesOf = (pageIds: readonly string[]) => ({
  $filter: {
    input: ENTRIES,
    cond: {
      $not: [{ $in: ['$$this.pageId', { $literal: pageIds.map(toOid) }] }],
    },
  },
});

/**
 * `skippedPageEntries` after a merge, for a pipeline `$set`; a document without the array merges
 * as if it were empty. Recorded entries get increasing `skippedAt`s in their walk order.
 */
const mergedEntries = ({ removedPageIds, recorded }: SkippedEntriesMerge) => ({
  $concatArrays: [
    withoutEntriesOf([
      ...removedPageIds,
      ...recorded.map((record) => record.pageId),
    ]),
    {
      $map: {
        input: {
          $literal: recorded.map((record, i) => ({
            pageId: toOid(record.pageId),
            revisionId: toOid(record.revisionId),
            reason: record.reason,
            i,
          })),
        },
        in: {
          pageId: '$$this.pageId',
          revisionId: '$$this.revisionId',
          reason: '$$this.reason',
          skippedAt: nextSkippedAt('$$this.i'),
        },
      },
    },
  ],
});

const progressFields = (progress: BackfillProgress) => ({
  progressMarker: toOid(progress.progressMarker),
  processed: progress.processed,
  skippedPages: progress.skippedPages,
});

/** Released by every ending, so the next claim needs no lease expiry. */
const releaseClaimFields = {
  claimedBy: null,
  leaseExpiresAt: null,
};

/** No failures in a row and no retry due: written wherever a run makes progress or settles. */
const noFailureFields = {
  failedAttempts: 0,
  retryAt: null,
};

/** Written by the endings that settle a Stop: the run is over, so a pending one is moot. */
const settledEndingFields = {
  ...releaseClaimFields,
  ...noFailureFields,
  stopRequested: false,
};

// A run is outstanding while it is requested, running, or failed with a retry due: the poll
// runs only then (design.md, Batch / Job Contract). It is also the set Stop applies to, so check
// a state added here against `requestStop`'s update. A query filter, where `$ne: null`
// also excludes a document written before `retryAt` existed.
const RUN_OUTSTANDING_FILTER = {
  _id: JOB_ID,
  $or: [
    { status: { $in: [JobStatus.REQUESTED, JobStatus.RUNNING] } },
    { status: JobStatus.FAILED, retryAt: { $ne: null } },
  ],
};

// Raw commands, not the query API: Prisma's `upsert` has no `$setOnInsert`, and `update`
// injects a `v` increment this v-less collection does not have.
//
// Returned as a model definition, not a `defineExtension` of its own: `page-link.ts` mounts it
// in its existing extension, because every extra `.$extends` in `utils/prisma.ts` lengthens
// the client type until `lint:typecheck` fails with TS2589 in unrelated files.
export const createPageLinkBackfillJobModel = (
  client: Pick<PrismaClient, '$runCommandRaw'>,
) => {
  // A pipeline update, so a lease or a timestamp can be taken from the database clock. Every
  // string that is data goes through `$literal`, or one starting with `$` would be read as a
  // field path.
  const fencedWrite = async (
    owner: string,
    context: string,
    set: Prisma.InputJsonObject,
  ): Promise<Prisma.JsonObject | null> => {
    const result = await client.$runCommandRaw({
      findAndModify: COLLECTION,
      query: { _id: JOB_ID, claimedBy: owner, status: JobStatus.RUNNING },
      update: [{ $set: set }],
      new: true,
    });
    throwOnWriteErrors(result, `backfill job ${context}`);
    const { value } = result;
    return value != null && typeof value === 'object' && !Array.isArray(value)
      ? value
      : null;
  };

  return {
    /**
     * Create the job document idle if it is missing; never touch an existing one, so coverage
     * and progress survive every later boot.
     *
     * Every field is written because raw inserts do not get the schema's `@default`s.
     */
    async ensureExists(): Promise<void> {
      const result = await client.$runCommandRaw({
        update: COLLECTION,
        updates: [
          {
            q: { _id: JOB_ID },
            u: {
              $setOnInsert: {
                status: JobStatus.IDLE,
                requestedScope: null,
                requestedAt: null,
                requestType: null,
                stopRequested: false,
                runCutoff: null,
                runTotal: null,
                coverage: 'none',
                coveredSince: null,
                progressMarker: null,
                processed: 0,
                skippedPages: 0,
                skippedPageEntries: [],
                skippedRunStartedAt: null,
                skippedRunOverCapUntil: null,
                completedAt: null,
                lastError: null,
                ...noFailureFields,
                claimedBy: null,
                leaseExpiresAt: null,
              },
            },
            upsert: true,
          },
        ],
      });
      throwOnWriteErrors(result, 'backfill job ensureExists');
    },

    /**
     * The admin's start: write the request and clear the previous run, so the loop's first claim
     * treats it as a new run over its own range; the skipped page entries stay. Refused while a
     * run is active (`requested`, `running` under a live lease, or `failed` with a retry due);
     * for a date scope once coverage is `all`, and for a run over skipped pages while no entry
     * is recorded, done or not. A dead owner's later fenced writes are refused too, since the
     * job is no longer `running`.
     *
     * @returns the document as written, or null when the request was refused
     */
    async requestStart(scope: BackfillScope): Promise<BackfillJobRow | null> {
      const result = await client.$runCommandRaw({
        findAndModify: COLLECTION,
        query: {
          _id: JOB_ID,
          ...(scope.kind === BackfillScopeKind.SKIPPED
            ? { 'skippedPageEntries.0': { $exists: true } }
            : { coverage: { $ne: 'all' } }),
          status: { $ne: JobStatus.REQUESTED },
          $expr: {
            $not: [
              { $or: [IS_RUNNING_WITH_LIVE_LEASE, IS_FAILED_WITH_RETRY_DUE] },
            ],
          },
        },
        update: {
          $set: {
            status: JobStatus.REQUESTED,
            requestedScope: toStoredScope(scope),
            stopRequested: false,
            runCutoff: null,
            runTotal: null,
            skippedRunStartedAt: null,
            skippedRunOverCapUntil: null,
            requestType: BackfillRequestType.START,
            ...progressFields({
              progressMarker: null,
              processed: 0,
              skippedPages: 0,
            }),
            ...releaseClaimFields,
            ...noFailureFields,
            lastError: null,
          },
          $currentDate: { requestedAt: true },
        },
        new: true,
      });
      throwOnWriteErrors(result, 'backfill job requestStart');
      return toWrittenRow(result.value);
    },

    /**
     * The admin's Stop, decided in one write from the state it finds:
     * - `requested`: the request is cancelled. A new run's goes back to `idle` with the request
     *   cleared; a resumed run's goes back to `stopped`, so it can still be resumed.
     * - `running` under a live lease: `stopRequested`, which the loop acts on at its checkpoint.
     * - `running` whose lease has expired: `stopped` with the claim released, since no loop will
     *   see the flag; the dead owner's later fenced writes are refused.
     * - `failed` with a retry due: `stopped`, with the retry cancelled. Nobody holds the claim
     *   while a retry waits, so nothing else has to see the Stop.
     *
     * @returns the document as written, or null when the Stop did not apply (any other state)
     */
    async requestStop(): Promise<BackfillJobRow | null> {
      const isRequested = { $eq: ['$status', JobStatus.REQUESTED] };
      const isNewRunRequest = {
        $and: [
          isRequested,
          { $eq: ['$requestType', BackfillRequestType.START] },
        ],
      };
      const keepIfLive = (field: string) => ({
        $cond: [IS_RUNNING_WITH_LIVE_LEASE, field, null],
      });
      const keepUnlessNewRunRequest = (field: string) => ({
        $cond: [isNewRunRequest, null, field],
      });

      const result = await client.$runCommandRaw({
        findAndModify: COLLECTION,
        query: RUN_OUTSTANDING_FILTER,
        update: [
          {
            $set: {
              status: {
                $cond: [
                  isNewRunRequest,
                  JobStatus.IDLE,
                  {
                    $cond: [
                      IS_RUNNING_WITH_LIVE_LEASE,
                      JobStatus.RUNNING,
                      JobStatus.STOPPED,
                    ],
                  },
                ],
              },
              stopRequested: IS_RUNNING_WITH_LIVE_LEASE,
              claimedBy: keepIfLive('$claimedBy'),
              leaseExpiresAt: keepIfLive('$leaseExpiresAt'),
              requestedScope: keepUnlessNewRunRequest('$requestedScope'),
              requestedAt: keepUnlessNewRunRequest('$requestedAt'),
              // A failed run's count ends with the Stop; a live run keeps its own until it settles.
              failedAttempts: {
                $cond: [IS_FAILED_WITH_RETRY_DUE, 0, '$failedAttempts'],
              },
              retryAt: null,
            },
          },
        ],
        new: true,
      });
      throwOnWriteErrors(result, 'backfill job requestStop');
      return toWrittenRow(result.value);
    },

    /**
     * The admin's Resume of a `stopped` or `failed` run: request it again, keeping its scope,
     * cutoff, total, marker and counts, so the next claim continues where it stopped. A failed
     * run gets its retries again, and its old error is cleared; one with a retry due is retried
     * now instead of at `retryAt`.
     *
     * @returns the document as written, or null when the job was neither `stopped` nor `failed`
     */
    async requestResume(): Promise<BackfillJobRow | null> {
      const result = await client.$runCommandRaw({
        findAndModify: COLLECTION,
        query: {
          _id: JOB_ID,
          status: { $in: [JobStatus.STOPPED, JobStatus.FAILED] },
        },
        update: {
          $set: {
            status: JobStatus.REQUESTED,
            stopRequested: false,
            requestType: BackfillRequestType.RESUME,
            ...noFailureFields,
            lastError: null,
          },
          $currentDate: { requestedAt: true },
        },
        new: true,
      });
      throwOnWriteErrors(result, 'backfill job requestResume');
      return toWrittenRow(result.value);
    },

    /**
     * Atomically claim the job for `owner`. Succeeds only for a `requested` job, a `running`
     * one that nobody holds or whose holder's lease has expired, or a `failed` one whose
     * `retryAt` has passed. Any other job is never handed out (rationale: design.md, "Stop and
     * resume" and "Failed run").
     *
     * A claim from `requested` clears any stale `stopRequested` in the same write; a take-over
     * keeps it, so a live Stop is not lost. Every claim clears `retryAt`; `failedAttempts` stays
     * until the run's first checkpoint.
     *
     * Expiry and the retry time are judged on the database clock (`$$NOW`), so instances whose
     * own clocks disagree cannot steal a live claim from each other.
     *
     * @throws when `leaseMs` is not a positive finite number, or the write is not confirmed
     *
     * @returns whether `owner` now holds the claim
     */
    async tryClaim(
      owner: string,
      { leaseMs }: BackfillClaimOptions,
    ): Promise<boolean> {
      assertValidLeaseMs(leaseMs);

      const result = await client.$runCommandRaw({
        findAndModify: COLLECTION,
        query: {
          _id: JOB_ID,
          $expr: {
            $or: [
              { $eq: ['$status', JobStatus.REQUESTED] },
              {
                $and: [
                  { $eq: ['$status', JobStatus.RUNNING] },
                  { $not: [HOLDS_LIVE_LEASE] },
                ],
              },
              {
                // Without the "set" test a bare `$lte` would also hand out a job whose retries
                // are used up: null sorts before `$$NOW`.
                $and: [
                  IS_FAILED_WITH_RETRY_DUE,
                  { $lte: ['$retryAt', '$$NOW'] },
                ],
              },
            ],
          },
        },
        // A pipeline update, so the lease can be computed from `$$NOW`. `$literal` stops an
        // owner id starting with `$` from being read as a field path.
        update: [
          {
            $set: {
              stopRequested: {
                $cond: [
                  { $eq: ['$status', JobStatus.REQUESTED] },
                  false,
                  '$stopRequested',
                ],
              },
              claimedBy: { $literal: owner },
              status: JobStatus.RUNNING,
              leaseExpiresAt: { $add: ['$$NOW', leaseMs] },
              retryAt: null,
            },
          },
        ],
      });
      throwOnWriteErrors(result, 'backfill job tryClaim');
      return result.value != null;
    },

    /**
     * Whether a run is outstanding: `requested`, `running`, or `failed` with a retry due.
     * False when the document is missing.
     */
    async isRunOutstanding(): Promise<boolean> {
      const result = await client.$runCommandRaw({
        find: COLLECTION,
        filter: RUN_OUTSTANDING_FILTER,
        projection: { _id: 1 },
        limit: 1,
      });
      const { firstBatch } = result.cursor as { firstBatch: unknown[] };
      return firstBatch.length > 0;
    },

    /**
     * The first claim of a run: store what the run walks, reset the progress fields and renew
     * the lease. A range run stores its cutoff and total; a run over skipped pages drops the done
     * entries and fixes its work set (`skippedRunStartedAt` now, and the over-cap bound).
     *
     * Like every write below, fenced in the filter itself on `owner` holding a `running` job, so
     * an owner that lost its claim cannot write; a refusal is returned, not thrown.
     *
     * @throws when `leaseMs` is not a positive finite number, or the write is not confirmed
     * @returns whether `owner` still held the claim and the write applied
     */
    async startRun(
      owner: string,
      start: BackfillRunStart,
      { leaseMs }: BackfillClaimOptions,
    ): Promise<boolean> {
      assertValidLeaseMs(leaseMs);
      const runFields =
        start.kind === 'range'
          ? { runCutoff: toDate(start.runCutoff) }
          : {
              runCutoff: null,
              skippedPageEntries: withoutEntriesOf(start.donePageIds),
              skippedRunStartedAt: nextSkippedAt(0),
              skippedRunOverCapUntil: toDate(start.overCapUntil),
            };
      const value = await fencedWrite(owner, 'startRun', {
        ...runFields,
        runTotal: start.runTotal,
        ...progressFields({
          progressMarker: null,
          processed: 0,
          skippedPages: 0,
        }),
        leaseExpiresAt: { $add: ['$$NOW', leaseMs] },
      });
      return value != null;
    },

    /**
     * Save the progress and the skipped page entry changes, and renew the lease. Saved progress
     * ends a run of failures, so the failure count restarts here.
     *
     * @throws when `leaseMs` is not a positive finite number, or the write is not confirmed
     * @returns the admin-owned flags of the written document, or null when `owner` no longer
     *          holds the claim or the document is gone
     */
    async checkpoint(
      owner: string,
      progress: BackfillProgress,
      entries: SkippedEntriesMerge,
      { leaseMs }: BackfillClaimOptions,
    ): Promise<BackfillCheckpointReply | null> {
      assertValidLeaseMs(leaseMs);
      const value = await fencedWrite(owner, 'checkpoint', {
        ...progressFields(progress),
        skippedPageEntries: mergedEntries(entries),
        failedAttempts: 0,
        leaseExpiresAt: { $add: ['$$NOW', leaseMs] },
      });
      if (value == null) return null;
      return { stopRequested: value.stopRequested === true };
    },

    /**
     * End the run on the admin's Stop, keeping the progress so Resume continues from it. The loop
     * stops only at a checkpoint, which has just saved the skipped page entry changes.
     */
    async finishStopped(
      owner: string,
      progress: BackfillProgress,
    ): Promise<boolean> {
      const value = await fencedWrite(owner, 'finishStopped', {
        ...progressFields(progress),
        ...settledEndingFields,
        status: JobStatus.STOPPED,
      });
      return value != null;
    },

    /**
     * End the run with its walk exhausted, recording the coverage a range run reached; a run
     * over skipped pages leaves the coverage and completion time alone.
     *
     * @returns the written document, or null when `owner` no longer holds the claim or the
     *          document is gone
     */
    async finishComplete(
      owner: string,
      progress: BackfillProgress,
      entries: SkippedEntriesMerge,
      completion: BackfillCompletion,
    ): Promise<BackfillJobRow | null> {
      const coverageFields =
        completion.kind === 'range'
          ? {
              coverage: completion.coverage,
              coveredSince: toDate(
                completion.coverage === 'partial'
                  ? completion.coveredSince
                  : null,
              ),
              completedAt: '$$NOW',
            }
          : {};
      const value = await fencedWrite(owner, 'finishComplete', {
        ...progressFields(progress),
        skippedPageEntries: mergedEntries(entries),
        ...settledEndingFields,
        status: JobStatus.COMPLETE,
        ...coverageFields,
        lastError: null,
      });
      return toWrittenRow(value);
    },

    /**
     * End the run on an error, count the failure, and schedule the retry: `retryAt` is the
     * delay for this many failures in a row from now, or null once they pass the cap or while a
     * Stop is pending, which leaves the job for the admin. The retry resumes from the marker
     * saved at the last checkpoint; the in-memory progress and skipped page entry changes are not
     * written, so the pages walked since then are redone and recorded then.
     *
     * @throws when a retry delay is not a positive finite number, or the write is not confirmed
     */
    async finishFailed(
      owner: string,
      lastError: string,
      { retryDelaysMs }: BackfillFailureOptions,
    ): Promise<boolean> {
      assertValidRetryDelays(retryDelaysMs);
      // One `$set` stage reads every field as it was before the write, so both fields start
      // from the stored count.
      const failuresInARow = {
        $add: [{ $ifNull: ['$failedAttempts', 0] }, 1],
      };
      const value = await fencedWrite(owner, 'finishFailed', {
        ...releaseClaimFields,
        status: JobStatus.FAILED,
        lastError: { $literal: lastError },
        failedAttempts: failuresInARow,
        retryAt: {
          $cond: [
            {
              $or: [
                { $eq: ['$stopRequested', true] },
                { $gt: [failuresInARow, retryDelaysMs.length] },
              ],
            },
            null,
            {
              $add: [
                '$$NOW',
                {
                  $arrayElemAt: [
                    { $literal: [...retryDelaysMs] },
                    { $subtract: [failuresInARow, 1] },
                  ],
                },
              ],
            },
          ],
        },
      });
      return value != null;
    },
  };
};
