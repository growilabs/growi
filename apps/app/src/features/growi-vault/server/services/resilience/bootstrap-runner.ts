/**
 * BootstrapRunner — central I/O orchestrator for vault bootstrap resilience.
 *
 * Coordinates: state machine, trigger resolver, heartbeat, retry policy.
 * All I/O is performed through injected dependencies (no direct model imports).
 *
 * Requirements: 1.1, 1.2, 1.7, 1.8, 1.10, 1.12, 2.1, 2.2, 2.4, 2.5, 2.6,
 *               3.1, 3.5, 3.6, 3.7, 5.4, 5.7
 */

import type { VaultInstructionModel } from '~/features/growi-vault/server/models/vault-instruction';
import type { VaultSyncStateModel } from '~/features/growi-vault/server/models/vault-sync-state';
import loggerFactory from '~/utils/logger';

import { createAdmittedNamespaceBuffers } from '../admitted-namespace-buffers';
import type { RenameGate } from '../rename-gate';
import type {
  PageGrantState,
  VaultNamespaceMapper,
} from '../vault-namespace-mapper';
import { createBootstrapHeartbeat } from './bootstrap-heartbeat';
import type { BootstrapState, TriggerSource } from './bootstrap-state-machine';
import { transition } from './bootstrap-state-machine';
import type { BootstrapEnvValue } from './bootstrap-trigger-resolver';
import { resolveAction } from './bootstrap-trigger-resolver';
import type { RetryConfig } from './retry-policy';
import { decideRetry } from './retry-policy';
import { isStaleBootstrapRunner } from './runner-liveness';

const logger = loggerFactory(
  'growi:features:growi-vault:service:resilience:bootstrap-runner',
);

// ---------------------------------------------------------------------------
// Audit action constants — mirrors activity.ts ACTION_VAULT_RESILIENCE_* values
// ---------------------------------------------------------------------------

const ACTION_BOOTSTRAP_STARTED = 'vault.resilience.bootstrap-started';
const ACTION_BOOTSTRAP_COMPLETED = 'vault.resilience.bootstrap-completed';
const ACTION_BOOTSTRAP_FAILED = 'vault.resilience.bootstrap-failed';
const ACTION_RETRY_ESCALATED = 'vault.resilience.retry-escalated';
const ACTION_RETRY_ABORTED = 'vault.resilience.retry-aborted';
const ACTION_STALE_RUNNING_DETECTED = 'vault.resilience.stale-running-detected';
const ACTION_FORCE_WARNING_ACTIVE = 'vault.resilience.force-warning-active';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface BootstrapStatus {
  readonly state: BootstrapState;
  readonly cursor: string | null;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly totalEstimated: number | null;
  readonly processed: number;
  readonly lastError: string | null;
  /** Last liveness signal written by the process that owns the run. */
  readonly heartbeatAt: Date | null;
  /**
   * True when `state` claims a run is in flight ('running' / 'verifying') but
   * no process has refreshed the heartbeat within the configured threshold —
   * the run was abandoned and will not progress on its own.
   *
   * Derived here rather than by callers so the staleness threshold stays a
   * server-side concern (see runner-liveness.ts).
   */
  readonly isStaleRunner: boolean;
}

export interface RetryStatus {
  readonly attemptNo: number;
  readonly nextAttemptAt: Date | null;
  readonly lastError: string | null;
  readonly aborted: boolean;
}

export interface DriftStatus {
  readonly lastSweepAt: Date | null;
  readonly lastWatermark: Date | null;
  readonly detectedSinceBoot: number;
  readonly repairsEmittedSinceBoot: number;
  readonly lastError: string | null;
}

export interface ResilienceStatus {
  readonly bootstrap: BootstrapStatus;
  readonly retry: RetryStatus | null;
  readonly drift: DriftStatus | null;
  readonly lastTriggerSource: TriggerSource | null;
  readonly forceWarningActive: boolean;
}

export interface VaultResilienceLayer {
  /**
   * Run the bootstrap pipeline.
   *
   * `opts.onRunning` is invoked synchronously after the initial state
   * transition to `'running'` has been committed to MongoDB (and, for
   * forceWipe runs, after the `op: 'reset-all'` instruction has been
   * issued). Callers that need to acknowledge "bootstrap has begun" to
   * a user (e.g. an HTTP request that should return 202 once admin
   * intent is durably recorded) can `await` on the moment this hook
   * fires while the rest of the pipeline continues in the background.
   */
  bootstrap(opts: {
    triggerSource: TriggerSource;
    onRunning?: () => void;
  }): Promise<void>;
  initOnStartup(): Promise<void>;
  getStatus(): Promise<ResilienceStatus>;
  abortAutoRetry(): Promise<void>;
  stop(): Promise<void>;
}

/** Thrown when a bootstrap is asked to start while this process is running one. */
export class BootstrapAlreadyRunningError extends Error {
  constructor() {
    super('A bootstrap is already running in this process');
    this.name = 'BootstrapAlreadyRunningError';
  }
}

/** What the resilience barrel needs from the runner beyond the public layer. */
export interface BootstrapRunner extends VaultResilienceLayer {
  /** `onStreamed` fires once every page has been read and the run is verifying. */
  initOnStartup(opts?: { onStreamed?: () => void }): Promise<void>;
}

// ---------------------------------------------------------------------------
// Internal page document type used in streaming
// ---------------------------------------------------------------------------

interface StreamedPageDoc extends PageGrantState {
  _id: { toString(): string };
  path: string | null | undefined;
  revision: { toString(): string } | null | undefined;
}

// ---------------------------------------------------------------------------
// Internal singleton doc fields read by this module
// ---------------------------------------------------------------------------

interface SyncStateFields {
  bootstrapState: BootstrapState;
  bootstrapCursor: { toString(): string } | null;
  bootstrapStartedAt: Date | null;
  bootstrapCompletedAt: Date | null;
  bootstrapTotalEstimated: number | null;
  bootstrapProcessed: number;
  bootstrapLastError: string | null;
  bootstrapInstanceId: string | null;
  bootstrapHeartbeatAt: Date | null;
  bootstrapLastTriggerSource: TriggerSource | null;
  bootstrapRetryAttempts: number;
  bootstrapRetryNextAt: Date | null;
  bootstrapRetryAborted: boolean;
  bootstrapStreamSnapshotMaxId: { toString(): string } | null;
  driftLastWatermark: Date | null;
  driftLastSweepAt: Date | null;
  driftDetectedSinceBoot: number;
  driftRepairsEmittedSinceBoot: number;
  driftLastError: string | null;
}

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

export interface BootstrapRunnerDeps {
  /** VaultSyncState Mongoose model — injected for testability. */
  vaultSyncState: Pick<
    VaultSyncStateModel,
    'findOneAndUpdate' | 'findOne' | 'updateOne'
  >;
  /** VaultInstruction Mongoose model — injected for testability. */
  vaultInstruction: Pick<VaultInstructionModel, 'create' | 'findOne'>;
  /** Page Mongoose model. */
  pageModel: {
    estimatedDocumentCount(): Promise<number>;
    find(
      query: object,
      projection?: object | null,
      options?: object | null,
    ): { cursor(): AsyncIterable<StreamedPageDoc> };
    findOne(
      query: object,
      projection?: object | null,
      options?: object | null,
    ): Promise<StreamedPageDoc | null>;
  };
  /** Namespace mapper for ACL-based routing. */
  namespaceMapper: Pick<VaultNamespaceMapper, 'computePageNamespaces'>;
  /** Decides whether each read page may be written now, at which path and by which grant. */
  renameGate: Pick<RenameGate, 'admitMany'>;
  /** Retry configuration. */
  retryConfig: RetryConfig;
  /** Heartbeat refresh interval in ms. */
  heartbeatIntervalMs: number;
  /** Age in ms beyond which a running heartbeat is considered stale. */
  heartbeatStaleMs: number;
  /** Optional audit log activity factory. */
  createActivity?: (activityData: ActivityData) => Promise<unknown>;
  /**
   * Returns the current value of `VAULT_BOOTSTRAP_ON_START` at status-read time.
   *
   * Called per `getStatus()` so the resulting ResilienceStatus can compare the
   * *current* env value against `bootstrapLastTriggerSource`. The persistent
   * "force still active" banner must only fire when both sides agree (last
   * bootstrap was env-force AND env is still `force`); using only the
   * persisted last-trigger-source produces stale warnings.
   */
  getBootstrapOnStartEnv: () => 'true' | 'false' | 'force';
  /**
   * Override for the completeness verify timeout. Tests use a short value to
   * exercise the timeout-failure path without waiting 5 minutes. Production
   * callers omit this so the module-level default applies.
   */
  verifyTimeoutMsOverride?: number;
}

/**
 * How long completeness verification waits while vault-manager makes no
 * progress (growi-vault-resilience design.md, Decision 6).
 */
const VERIFY_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Polling interval for the completeness verify wait loop.
 *
 * 500ms is a balance between responsiveness (state flips to 'done' soon after
 * vault-manager processes the last instruction) and DB load (one findOne per
 * poll).
 */
const VERIFY_POLL_INTERVAL_MS = 500;

/** Max pages a namespace buffers before it is written, and per bulk-upsert instruction. */
const BULK_UPSERT_CHUNK_SIZE = 1000;

interface ActivityData {
  action: string;
  user: null;
  ip: string;
  data?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Reads the singleton doc and returns it (or null if not found). */
async function readSingleton(
  vss: BootstrapRunnerDeps['vaultSyncState'],
): Promise<(SyncStateFields & { _id: string }) | null> {
  const doc = await vss.findOne({ _id: 'singleton' }).lean();
  return doc as (SyncStateFields & { _id: string }) | null;
}

/** Map TriggerSource to BootstrapEnvValue for the resolver. */
function triggerSourceToEnvValue(src: TriggerSource): BootstrapEnvValue {
  if (src === 'env-force') return 'force';
  if (src === 'env-true') return 'true';
  // admin-force-wipe behaves like forceOverride
  return 'force';
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createBootstrapRunner(
  deps: BootstrapRunnerDeps,
): BootstrapRunner {
  const {
    vaultSyncState,
    vaultInstruction,
    pageModel,
    namespaceMapper,
    renameGate,
    retryConfig,
    heartbeatIntervalMs,
    heartbeatStaleMs,
    createActivity,
    getBootstrapOnStartEnv,
    verifyTimeoutMsOverride,
  } = deps;

  const verifyTimeoutMs = verifyTimeoutMsOverride ?? VERIFY_TIMEOUT_MS;

  const heartbeat = createBootstrapHeartbeat({
    // heartbeat only needs updateOne / findOne — cast to satisfy its narrower Pick type
    vaultSyncState: vaultSyncState as Parameters<
      typeof createBootstrapHeartbeat
    >[0]['vaultSyncState'],
    intervalMs: heartbeatIntervalMs,
    staleThresholdMs: heartbeatStaleMs,
  });

  // -------------------------------------------------------------------------
  // Completeness check — both conditions must pass (AND)
  // -------------------------------------------------------------------------

  interface CompletenessResult {
    ok: boolean;
    reason: string | null;
  }

  async function checkCompleteness(opts: {
    lastInstructionId: { toString(): string } | null;
    namespaceBuffersEmpty: boolean;
  }): Promise<CompletenessResult> {
    const { lastInstructionId, namespaceBuffersEmpty } = opts;

    // Condition 1: namespace buffers must be fully flushed
    if (!namespaceBuffersEmpty) {
      return {
        ok: false,
        reason:
          'Completeness check failed: namespace buffers not fully flushed',
      };
    }

    // No instructions emitted → empty DB, treat as OK
    if (lastInstructionId == null) {
      return { ok: true, reason: null };
    }

    // Condition 2: vault-manager has acknowledged processing of the last
    // emitted instruction (processedAt != null). Poll until processed, or
    // until vault-manager makes no progress for verifyTimeoutMs.
    let oldestWaiting: string | null = null;
    let deadline = Date.now() + verifyTimeoutMs;
    while (true) {
      const committed = await vaultInstruction.findOne({
        _id: lastInstructionId,
      });
      if (committed == null) {
        return {
          ok: false,
          reason: 'Completeness check failed: last instruction not committed',
        };
      }
      if (committed.processedAt != null) {
        return { ok: true, reason: null };
      }
      if (committed.abandonedAt != null) {
        return {
          ok: false,
          reason:
            'Completeness check failed: vault-manager abandoned the last instruction',
        };
      }
      // vault-manager applies instructions one at a time, roughly in this order.
      // issuedAt alone keeps the { processedAt, issuedAt } index usable.
      const oldest = await vaultInstruction.findOne(
        { processedAt: null, abandonedAt: null },
        { _id: 1 },
        { sort: { issuedAt: 1 } },
      );
      const nowWaiting = oldest?._id.toString() ?? null;
      if (nowWaiting !== oldestWaiting) {
        oldestWaiting = nowWaiting;
        deadline = Date.now() + verifyTimeoutMs;
      }
      if (Date.now() >= deadline) {
        return {
          ok: false,
          reason:
            'Completeness check failed: vault-manager processed no instruction within timeout',
        };
      }
      await new Promise((resolve) =>
        setTimeout(resolve, VERIFY_POLL_INTERVAL_MS),
      );
    }
  }

  // -------------------------------------------------------------------------
  // Core bootstrap execution
  // -------------------------------------------------------------------------

  async function executeBootstrap(opts: {
    triggerSource: TriggerSource;
    forceWipe: boolean;
    isStaleResume: boolean;
    currentRetryAttempts: number;
    onRunning?: () => void;
    onStreamed?: () => void;
  }): Promise<void> {
    const {
      triggerSource,
      forceWipe,
      isStaleResume,
      currentRetryAttempts,
      onRunning,
      onStreamed,
    } = opts;

    // --- Step 1: Acquire heartbeat instance ID
    await heartbeat.acquireInstance();

    let emitResetAll = false;

    // --- Step 2: Transition state → running (multi-step for resume paths)
    {
      const current = await readSingleton(vaultSyncState);
      const currentState: BootstrapState = current?.bootstrapState ?? 'pending';

      if (forceWipe) {
        // forceOverride: single transition from ANY state → running
        const result = transition(currentState, { type: 'forceOverride' });
        if (!result.ok) {
          logger.warn(
            { reason: result.reason },
            'Bootstrap forceOverride rejected',
          );
          return;
        }
        for (const se of result.sideEffects) {
          if (se.kind === 'emitResetAll') emitResetAll = true;
        }

        await vaultSyncState.updateOne(
          { _id: 'singleton' },
          {
            $set: {
              bootstrapState: result.next,
              bootstrapStartedAt: new Date(),
              bootstrapProcessed: 0,
              bootstrapCompletedAt: null,
              bootstrapLastError: null,
              bootstrapLastTriggerSource: triggerSource,
              bootstrapRetryAttempts: currentRetryAttempts,
              // A wipe re-seeds from the first page, so any cursor from an
              // earlier run is not a valid resume point. Clear it here, not
              // just in the local `resumeCursor` below: if this run dies before
              // it streams its first page (which is what overwrites the field),
              // the leftover cursor would make the next resume skip every page
              // below it — leaving those pages missing from the wiped
              // repository while the completeness check still passes.
              bootstrapCursor: null,
            },
          },
          { upsert: true },
        );
      } else if (isStaleResume && currentState === 'running') {
        // Stale running: running → staleRunningDetected → retrying → start → running
        await createActivity?.({
          action: ACTION_STALE_RUNNING_DETECTED,
          user: null,
          ip: '127.0.0.1',
        });
        const toRetrying = transition(currentState, {
          type: 'staleRunningDetected',
        });
        if (!toRetrying.ok) {
          logger.warn(
            { reason: toRetrying.reason },
            'Stale-resume transition rejected',
          );
          return;
        }
        await vaultSyncState.updateOne(
          { _id: 'singleton' },
          { $set: { bootstrapState: toRetrying.next } },
        );

        const toRunning = transition(toRetrying.next, {
          type: 'start',
          triggerSource,
        });
        if (!toRunning.ok) {
          logger.warn(
            { reason: toRunning.reason },
            'Stale-resume start rejected',
          );
          return;
        }
        await vaultSyncState.updateOne(
          { _id: 'singleton' },
          {
            $set: {
              bootstrapState: toRunning.next,
              bootstrapStartedAt: new Date(),
              bootstrapProcessed: 0,
              bootstrapLastTriggerSource: triggerSource,
              bootstrapRetryAttempts: currentRetryAttempts,
            },
          },
        );
      } else if (currentState === 'failed' || currentState === 'retrying') {
        // Resume from failed/retrying:
        //   failed → retryScheduled → retrying → start → running
        const retryDecision = decideRetry(retryConfig, currentRetryAttempts);

        let stateBeforeStart: BootstrapState = currentState;
        if (currentState === 'failed') {
          const toRetrying = transition(currentState, {
            type: 'retryScheduled',
            attemptNo: retryDecision.attemptNo,
          });
          if (!toRetrying.ok) {
            logger.warn(
              { reason: toRetrying.reason },
              'Retry transition rejected',
            );
            return;
          }
          stateBeforeStart = toRetrying.next;
          await vaultSyncState.updateOne(
            { _id: 'singleton' },
            { $set: { bootstrapState: stateBeforeStart } },
          );
        }

        const toRunning = transition(stateBeforeStart, {
          type: 'start',
          triggerSource,
        });
        if (!toRunning.ok) {
          logger.warn({ reason: toRunning.reason }, 'Resume start rejected');
          return;
        }
        await vaultSyncState.updateOne(
          { _id: 'singleton' },
          {
            $set: {
              bootstrapState: toRunning.next,
              bootstrapStartedAt: new Date(),
              bootstrapProcessed: 0,
              bootstrapLastError: null,
              bootstrapLastTriggerSource: triggerSource,
              bootstrapRetryAttempts: retryDecision.attemptNo,
            },
          },
        );
      } else {
        // Standard start: pending → start → running
        const result = transition(currentState, {
          type: 'start',
          triggerSource,
        });
        if (!result.ok) {
          logger.warn(
            { reason: result.reason },
            'Bootstrap transition rejected',
          );
          return;
        }
        await vaultSyncState.updateOne(
          { _id: 'singleton' },
          {
            $set: {
              bootstrapState: result.next,
              bootstrapStartedAt: new Date(),
              bootstrapProcessed: 0,
              bootstrapCompletedAt: null,
              bootstrapLastError: null,
              bootstrapLastTriggerSource: triggerSource,
              bootstrapRetryAttempts: currentRetryAttempts,
            },
          },
          { upsert: true },
        );
      }
    }

    let reachedRunningHandshake = false;
    try {
      if (emitResetAll) {
        await vaultInstruction.create({
          op: 'reset-all',
          payload: {},
          issuedAt: new Date(),
        });
        await createActivity?.({
          action: ACTION_FORCE_WARNING_ACTIVE,
          user: null,
          ip: '127.0.0.1',
        });
      }

      // Signal the synchronous handshake point. State is now 'running' in the
      // DB, the reset-all instruction (if applicable) has been queued for
      // vault-manager, and the audit trail has captured the destructive intent.
      // Callers awaiting `onRunning` (typically an HTTP route returning 202)
      // can now respond — subsequent work continues in the background but the
      // gateway already returns 503 for any client clone, so no inconsistent
      // state is observable.
      onRunning?.();
      reachedRunningHandshake = true;

      await createActivity?.({
        action: ACTION_BOOTSTRAP_STARTED,
        user: null,
        ip: '127.0.0.1',
        data: { triggerSource, forceWipe },
      });

      // --- Step 3: Estimate total pages
      const totalEstimated = await pageModel.estimatedDocumentCount();
      await vaultSyncState.updateOne(
        { _id: 'singleton' },
        { $set: { bootstrapTotalEstimated: totalEstimated } },
      );

      // --- Step 4: Record snapshot max ID for completeness check
      // Find the page with the highest _id at snapshot time (no trash filter — layering principle).
      const snapshotMaxPage = await pageModel.findOne({}, null, {
        sort: { _id: -1 },
      });
      const snapshotMaxId = snapshotMaxPage?._id ?? null;
      if (snapshotMaxId != null) {
        await vaultSyncState.updateOne(
          { _id: 'singleton' },
          { $set: { bootstrapStreamSnapshotMaxId: snapshotMaxId } },
        );
      }

      // --- Step 5: Start heartbeat refresh
      heartbeat.refresh();

      // --- Step 6: Stream pages and accumulate per-namespace buffers
      const doc = await readSingleton(vaultSyncState);
      const resumeCursor = forceWipe ? null : (doc?.bootstrapCursor ?? null);

      let processed = 0;
      let lastInstructionId: { toString(): string } | null = null;
      // The gate decides each namespace's pages right before they are inserted
      // (see growi-vault-resilience design.md, BootstrapRunner).
      const namespaceBuffers = createAdmittedNamespaceBuffers({
        renameGate,
        namespaceMapper,
        chunkSize: BULK_UPSERT_CHUNK_SIZE,
        insert: async (namespace, entries) => {
          const instruction = await vaultInstruction.create({
            op: 'bulk-upsert',
            payload: { namespace, entries: [...entries] },
            issuedAt: new Date(),
          });
          lastInstructionId = (instruction as { _id: { toString(): string } })
            ._id;
        },
      });

      // Only the pages up to the snapshot: a page created during the run is left
      // to the incremental sync (growi-vault-resilience design.md, Decision 6).
      // In _id order, so that bootstrapCursor is a valid resume point. No
      // trash/status filter: vault-manager's isExcludedFromVault excludes them.
      const pages =
        snapshotMaxId == null
          ? []
          : pageModel
              .find(
                {
                  _id: {
                    $lte: snapshotMaxId,
                    ...(resumeCursor != null && { $gt: resumeCursor }),
                  },
                },
                null,
                { sort: { _id: 1 } },
              )
              .cursor();

      for await (const page of pages) {
        processed += 1;

        // Skip pages without revision (intermediate path pages)
        if (page.revision != null) {
          await namespaceBuffers.add(
            {
              pageId: page._id.toString(),
              pagePath: page.path ?? '',
              revisionId: page.revision.toString(),
            },
            page,
          );
        }

        await vaultSyncState.updateOne(
          { _id: 'singleton' },
          {
            $set: {
              bootstrapCursor: page._id,
              bootstrapProcessed: processed,
            },
          },
        );
      }

      // --- Step 7: Flush remaining buffers
      await namespaceBuffers.flushAll();

      // --- Step 8: Transition to verifying
      // Every page has been read, so a run that fails from here on must read
      // them all again: no resume point (growi-vault-resilience design.md,
      // Decision 6).
      await vaultSyncState.updateOne(
        { _id: 'singleton' },
        {
          $set: {
            bootstrapCursor: null,
            bootstrapState: 'verifying',
            bootstrapCompletenessLastCheckedAt: new Date(),
          },
        },
      );
      onStreamed?.();

      // --- Step 9: Completeness check
      const namespaceBuffersEmpty = namespaceBuffers.isEmpty();
      const completeness = await checkCompleteness({
        lastInstructionId,
        namespaceBuffersEmpty,
      });

      if (completeness.ok) {
        await vaultSyncState.updateOne(
          { _id: 'singleton' },
          {
            $set: {
              bootstrapState: 'done',
              bootstrapCompletedAt: new Date(),
              bootstrapCursor: null,
              bootstrapCompletenessLastResult: 'ok',
              bootstrapRetryAttempts: 0,
              bootstrapRetryNextAt: null,
              bootstrapRetryAborted: false,
            },
          },
        );

        logger.info({ processed }, 'Bootstrap completed successfully');

        await createActivity?.({
          action: ACTION_BOOTSTRAP_COMPLETED,
          user: null,
          ip: '127.0.0.1',
        });
      } else {
        const failReason = completeness.reason ?? 'Completeness check failed';
        await vaultSyncState.updateOne(
          { _id: 'singleton' },
          {
            $set: {
              bootstrapState: 'failed',
              bootstrapLastError: failReason,
              bootstrapCompletenessLastResult: 'failed',
            },
          },
        );

        logger.error({ failReason }, 'Bootstrap completeness check failed');

        await createActivity?.({
          action: ACTION_BOOTSTRAP_FAILED,
          user: null,
          ip: '127.0.0.1',
        });
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      logger.error({ error }, 'Bootstrap threw an error');

      await vaultSyncState.updateOne(
        { _id: 'singleton' },
        {
          $set: { bootstrapState: 'failed', bootstrapLastError: errorMessage },
        },
      );

      await createActivity?.({
        action: ACTION_BOOTSTRAP_FAILED,
        user: null,
        ip: '127.0.0.1',
        data: { error: errorMessage },
      });

      // Preserve the caller's rejection before startup is acknowledged.
      if (!reachedRunningHandshake) throw error;
    } finally {
      heartbeat.stop();
    }
  }

  // -------------------------------------------------------------------------
  // Public interface
  // -------------------------------------------------------------------------

  async function resolveAndRun(opts: {
    triggerSource: TriggerSource;
    onRunning?: () => void;
    onStreamed?: () => void;
  }): Promise<void> {
    const { triggerSource, onRunning, onStreamed } = opts;

    // Read current persisted state
    const doc = await readSingleton(vaultSyncState);
    const currentState: BootstrapState = doc?.bootstrapState ?? 'pending';
    const retryAttempts: number = doc?.bootstrapRetryAttempts ?? 0;
    const retryAborted: boolean = doc?.bootstrapRetryAborted ?? false;

    // Detect stale running
    const isStale = await heartbeat.detectStaleRunning();

    // Determine env value from trigger source
    const envValue = triggerSourceToEnvValue(triggerSource);

    // retryAllowed: retry budget not exhausted and not manually aborted
    const retryAllowed =
      !retryAborted && retryAttempts < retryConfig.maxAttempts;

    // Resolve the action
    const action = resolveAction(envValue, currentState, retryAllowed, isStale);

    logger.info(
      { action: action.kind, currentState, triggerSource },
      'Bootstrap trigger resolved',
    );

    if (action.kind === 'skip') {
      // When retry budget is exhausted (not operator-aborted), escalate from failed/retrying.
      // retryAllowed=false covers both aborted and exhausted cases; disambiguate here.
      const isRetryBudgetExhausted =
        !retryAborted && !decideRetry(retryConfig, retryAttempts).shouldRetry;
      if (
        isRetryBudgetExhausted &&
        (currentState === 'failed' || currentState === 'retrying')
      ) {
        // failed → retrying is required before retryExhausted is a valid transition
        let stateBeforeEscalate: BootstrapState = currentState;
        if (currentState === 'failed') {
          const toRetrying = transition(currentState, {
            type: 'retryScheduled',
            attemptNo: retryAttempts,
          });
          if (!toRetrying.ok) {
            logger.warn(
              { reason: toRetrying.reason },
              'Escalation: retryScheduled rejected',
            );
            return;
          }
          stateBeforeEscalate = toRetrying.next;
        }
        const toEscalated = transition(stateBeforeEscalate, {
          type: 'retryExhausted',
        });
        if (toEscalated.ok) {
          await vaultSyncState.updateOne(
            { _id: 'singleton' },
            { $set: { bootstrapState: toEscalated.next } },
          );
          logger.warn(
            { retryAttempts },
            'Bootstrap retry budget exhausted — escalating',
          );
          await createActivity?.({
            action: ACTION_RETRY_ESCALATED,
            user: null,
            ip: '127.0.0.1',
            data: { retryAttempts },
          });
        }
      }
      return;
    }

    const forceWipe = action.kind === 'forceWipe';
    const isStaleResume = action.kind === 'resumeFromCursor' && isStale;

    await executeBootstrap({
      triggerSource: action.triggerSource as TriggerSource,
      forceWipe,
      isStaleResume,
      currentRetryAttempts: retryAttempts,
      onRunning,
      onStreamed,
    });
  }

  // One run at a time in this process: a second one would share the heartbeat
  // and race the first one's final state write.
  let inFlight = false;
  async function runExclusively(
    opts: Parameters<typeof resolveAndRun>[0],
  ): Promise<void> {
    if (inFlight) {
      throw new BootstrapAlreadyRunningError();
    }
    inFlight = true;
    try {
      await resolveAndRun(opts);
    } finally {
      inFlight = false;
    }
  }

  return {
    async bootstrap(opts: {
      triggerSource: TriggerSource;
      onRunning?: () => void;
    }): Promise<void> {
      await runExclusively(opts);
    },

    async initOnStartup(opts?: { onStreamed?: () => void }): Promise<void> {
      const doc = await readSingleton(vaultSyncState);
      if (doc == null) {
        await vaultSyncState.findOneAndUpdate(
          { _id: 'singleton' },
          {
            $setOnInsert: { bootstrapState: 'pending', bootstrapProcessed: 0 },
          },
          { upsert: true, new: true } as Parameters<
            VaultSyncStateModel['findOneAndUpdate']
          >[2],
        );
      }

      await runExclusively({
        triggerSource: 'env-true',
        onStreamed: opts?.onStreamed,
      });
    },

    async getStatus(): Promise<ResilienceStatus> {
      const doc = await readSingleton(vaultSyncState);

      if (doc == null) {
        return {
          bootstrap: {
            state: 'pending',
            cursor: null,
            startedAt: null,
            completedAt: null,
            totalEstimated: null,
            processed: 0,
            lastError: null,
            heartbeatAt: null,
            isStaleRunner: false,
          },
          retry: null,
          drift: null,
          lastTriggerSource: null,
          forceWarningActive: false,
        };
      }

      const bootstrap: BootstrapStatus = {
        state: doc.bootstrapState,
        cursor: doc.bootstrapCursor?.toString() ?? null,
        startedAt: doc.bootstrapStartedAt,
        completedAt: doc.bootstrapCompletedAt,
        totalEstimated: doc.bootstrapTotalEstimated,
        processed: doc.bootstrapProcessed,
        lastError: doc.bootstrapLastError,
        heartbeatAt: doc.bootstrapHeartbeatAt,
        isStaleRunner: isStaleBootstrapRunner({
          state: doc.bootstrapState,
          heartbeatAt: doc.bootstrapHeartbeatAt,
          staleThresholdMs: heartbeatStaleMs,
        }),
      };

      // RetryStatus: expose when retry attempts > 0 or state indicates retry
      const hasRetryInfo =
        doc.bootstrapRetryAttempts > 0 ||
        doc.bootstrapRetryNextAt != null ||
        doc.bootstrapState === 'retrying' ||
        doc.bootstrapState === 'escalated';

      const retry: RetryStatus | null = hasRetryInfo
        ? {
            attemptNo: doc.bootstrapRetryAttempts,
            nextAttemptAt: doc.bootstrapRetryNextAt,
            lastError: doc.bootstrapLastError,
            aborted: doc.bootstrapRetryAborted,
          }
        : null;

      // DriftStatus: expose when drift sweep has run
      const hasDriftInfo =
        doc.driftLastSweepAt != null || doc.driftDetectedSinceBoot > 0;
      const drift: DriftStatus | null = hasDriftInfo
        ? {
            lastSweepAt: doc.driftLastSweepAt,
            lastWatermark: doc.driftLastWatermark,
            detectedSinceBoot: doc.driftDetectedSinceBoot,
            repairsEmittedSinceBoot: doc.driftRepairsEmittedSinceBoot,
            lastError: doc.driftLastError,
          }
        : null;

      const lastTriggerSource = doc.bootstrapLastTriggerSource;
      // forceWarningActive: only true when BOTH the last bootstrap was env-force
      // AND VAULT_BOOTSTRAP_ON_START is still 'force'. Banner copy reads
      // "Restarting while this env var is still set to `force` will wipe...",
      // so the warning is meaningful only while both sides remain true.
      const forceWarningActive =
        lastTriggerSource === 'env-force' &&
        getBootstrapOnStartEnv() === 'force';

      return {
        bootstrap,
        retry,
        drift,
        lastTriggerSource,
        forceWarningActive,
      };
    },

    async abortAutoRetry(): Promise<void> {
      const doc = await readSingleton(vaultSyncState);
      const currentState: BootstrapState = doc?.bootstrapState ?? 'pending';

      const updates: Record<string, unknown> = {
        bootstrapRetryAttempts: 0,
        bootstrapRetryAborted: true,
        bootstrapRetryNextAt: null,
      };

      // Downgrade escalated → failed so operators can inspect
      if (currentState === 'escalated') {
        updates.bootstrapState = 'failed';
      }

      await vaultSyncState.updateOne({ _id: 'singleton' }, { $set: updates });

      logger.info('Auto-retry aborted by operator');

      await createActivity?.({
        action: ACTION_RETRY_ABORTED,
        user: null,
        ip: '127.0.0.1',
      });
    },

    stop(): Promise<void> {
      heartbeat.stop();
      return Promise.resolve();
    },
  };
}
