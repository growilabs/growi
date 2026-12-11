/**
 * BootstrapRunner — central I/O orchestrator for vault bootstrap resilience.
 *
 * Coordinates: state machine, trigger resolver, heartbeat, retry policy. A run
 * writes one `rebuild` instruction and waits for vault-manager's record of that
 * run (growi-vault-page-placement design.md, BootstrapRunner); it reads no page.
 * All I/O is performed through injected dependencies (no direct model imports).
 */

import crypto from 'node:crypto';
import type {
  VaultInstruction,
  VaultReconcileRunView,
} from '@growi/core/dist/interfaces/vault';

import type { VaultReconcileRunModel } from '~/features/growi-vault/server/models/vault-reconcile-run';
import type { VaultSyncStateModel } from '~/features/growi-vault/server/models/vault-sync-state';
import loggerFactory from '~/utils/logger';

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
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly totalEstimated: number | null;
  /** Pages vault-manager has placed so far in the rebuild run this bootstrap waits on. */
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
   * transition to `'running'` has been committed to MongoDB. Callers that need to acknowledge "bootstrap has begun" to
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
  /**
   * `onWaiting` fires once the run waits for vault-manager's record of it, so
   * startup need not wait for the rebuild itself, which can take hours.
   */
  initOnStartup(opts?: { onWaiting?: () => void }): Promise<void>;
  /**
   * Resumes waiting for the rebuild a previous process left in 'verifying'
   * (requirement 7.4). Writes no instruction; resolves at once when there is
   * nothing to wait for.
   */
  resumeWaiting(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Internal singleton doc fields read by this module
// ---------------------------------------------------------------------------

interface SyncStateFields {
  bootstrapState: BootstrapState;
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
  bootstrapRunId?: string | null;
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
  /** Writes the rebuild instruction; false when it gave up after a retry. */
  writeInstruction: (instruction: VaultInstruction) => Promise<boolean>;
  /** Read model of vault-manager's reconcile runs. */
  vaultReconcileRun: Pick<VaultReconcileRunModel, 'findByRunId'>;
  /** Whether the rebuild instruction of the run is still waiting for vault-manager. */
  isRebuildPending: (runId: string) => Promise<boolean>;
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
  /** How often the run record is read while waiting; tests shorten it. */
  runPollIntervalMs?: number;
}

/** One read of a single document per poll keeps the wait cheap (research.md, Decision Updates). */
const RUN_POLL_INTERVAL_MS = 1000;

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
    writeInstruction,
    vaultReconcileRun,
    isRebuildPending,
    retryConfig,
    heartbeatIntervalMs,
    heartbeatStaleMs,
    createActivity,
    getBootstrapOnStartEnv,
    runPollIntervalMs = RUN_POLL_INTERVAL_MS,
  } = deps;

  const heartbeat = createBootstrapHeartbeat({
    // heartbeat only needs updateOne / findOne — cast to satisfy its narrower Pick type
    vaultSyncState: vaultSyncState as Parameters<
      typeof createBootstrapHeartbeat
    >[0]['vaultSyncState'],
    intervalMs: heartbeatIntervalMs,
    staleThresholdMs: heartbeatStaleMs,
  });

  let stopped = false;

  async function recordFailure(lastError: string): Promise<void> {
    await vaultSyncState.updateOne(
      { _id: 'singleton' },
      { $set: { bootstrapState: 'failed', bootstrapLastError: lastError } },
    );
    await createActivity?.({
      action: ACTION_BOOTSTRAP_FAILED,
      user: null,
      ip: '127.0.0.1',
      data: { error: lastError },
    });
  }

  // -------------------------------------------------------------------------
  // Waiting for vault-manager's record of the rebuild run
  // -------------------------------------------------------------------------

  /**
   * The run, or undefined while it is not recorded yet; null when it never
   * will be. vault-manager records a run before it marks the rebuild
   * instruction processed or abandoned, except when it does not know the op
   * at all (an older vault-manager), so the run is read again once the
   * instruction has ended.
   */
  async function readRun(
    runId: string,
  ): Promise<VaultReconcileRunView | undefined | null> {
    const run = await vaultReconcileRun.findByRunId(runId);
    if (run != null) {
      return run;
    }
    if (await isRebuildPending(runId)) {
      return undefined;
    }
    return (await vaultReconcileRun.findByRunId(runId)) ?? null;
  }

  /** Ends the bootstrap, unless a newer run has replaced the one it waited on. */
  async function endOwnRun(
    ownRun: Record<string, unknown>,
    runId: string,
    outcome:
      | { readonly state: 'done'; readonly placedPageCount: number }
      | { readonly state: 'failed'; readonly lastError: string },
  ): Promise<void> {
    const $set =
      outcome.state === 'done'
        ? {
            bootstrapState: 'done',
            bootstrapCompletedAt: new Date(),
            bootstrapProcessed: outcome.placedPageCount,
            bootstrapRetryAttempts: 0,
            bootstrapRetryNextAt: null,
            bootstrapRetryAborted: false,
          }
        : {
            bootstrapState: 'failed',
            bootstrapLastError: outcome.lastError,
          };
    const { matchedCount } = await vaultSyncState.updateOne(ownRun, { $set });
    if (matchedCount === 0) {
      return;
    }
    if (outcome.state === 'done') {
      logger.info(
        { runId, placedPageCount: outcome.placedPageCount },
        'Bootstrap completed successfully',
      );
      await createActivity?.({
        action: ACTION_BOOTSTRAP_COMPLETED,
        user: null,
        ip: '127.0.0.1',
      });
      return;
    }
    logger.error({ runId }, outcome.lastError);
    await createActivity?.({
      action: ACTION_BOOTSTRAP_FAILED,
      user: null,
      ip: '127.0.0.1',
      data: { error: outcome.lastError },
    });
  }

  /**
   * Polls the run until it ends, then ends the bootstrap the same way. Every
   * write is conditioned on this run still being the one the bootstrap waits
   * on: a newer rebuild started elsewhere supersedes this run, and its failure
   * must not end the newer one.
   *
   * vault-manager keeps the run going whatever happens here, so a failed read
   * or write only costs one poll: the wait ends only with the run or `stop()`.
   * Retrying the final write is safe, as it matches only while still waiting.
   */
  async function waitForRun(runId: string): Promise<void> {
    const ownRun = {
      _id: 'singleton',
      bootstrapState: 'verifying',
      bootstrapRunId: runId,
    };
    let placedPageCount: number | null = null;

    while (!stopped) {
      try {
        // biome-ignore lint/performance/noAwaitInLoops: polls one run until it ends
        const ended = await pollRun(runId, ownRun, placedPageCount);
        if (ended.kind === 'ended') {
          return;
        }
        placedPageCount = ended.placedPageCount;
      } catch (err) {
        logger.warn(
          { err, runId },
          'Waiting for the rebuild run failed; retrying',
        );
      }
      await new Promise((resolve) => setTimeout(resolve, runPollIntervalMs));
    }
  }

  /** One poll: ends the bootstrap when the run has ended, records its progress otherwise. */
  async function pollRun(
    runId: string,
    ownRun: Record<string, unknown>,
    placedPageCount: number | null,
  ): Promise<
    | { readonly kind: 'ended' }
    | { readonly kind: 'waiting'; readonly placedPageCount: number | null }
  > {
    const run = await readRun(runId);

    if (run === null) {
      await endOwnRun(ownRun, runId, {
        state: 'failed',
        lastError:
          'vault-manager ended the rebuild instruction without recording its run (is vault-manager up to date?)',
      });
      return { kind: 'ended' };
    }
    if (run?.status === 'done') {
      await endOwnRun(ownRun, runId, {
        state: 'done',
        placedPageCount: run.placedPageCount,
      });
      return { kind: 'ended' };
    }
    if (run?.status === 'failed') {
      const { failure } = run;
      await endOwnRun(ownRun, runId, {
        state: 'failed',
        lastError:
          failure.kind === 'error'
            ? `Rebuild run failed: ${failure.message}`
            : `Rebuild run failed (${failure.kind})`,
      });
      return { kind: 'ended' };
    }

    if (run != null && run.placedPageCount !== placedPageCount) {
      await vaultSyncState.updateOne(ownRun, {
        $set: { bootstrapProcessed: run.placedPageCount },
      });
      return { kind: 'waiting', placedPageCount: run.placedPageCount };
    }
    return { kind: 'waiting', placedPageCount };
  }

  /** Waits for the run a previous process left in 'verifying'; false when there is none. */
  async function resumeWaitingIfLeft(
    doc: (SyncStateFields & { _id: string }) | null,
    onWaiting?: () => void,
  ): Promise<boolean> {
    const runId = doc?.bootstrapRunId;
    if (doc?.bootstrapState !== 'verifying' || runId == null) {
      return false;
    }
    logger.info({ runId }, 'Resuming the wait for the rebuild run');
    await heartbeat.acquireInstance();
    heartbeat.refresh();
    try {
      onWaiting?.();
      await waitForRun(runId);
    } finally {
      heartbeat.stop();
    }
    return true;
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
    onWaiting?: () => void;
  }): Promise<void> {
    const {
      triggerSource,
      forceWipe,
      isStaleResume,
      currentRetryAttempts,
      onRunning,
      onWaiting,
    } = opts;

    // Fields every run starts from: this run has no run id or progress yet.
    const newRunFields = {
      bootstrapStartedAt: new Date(),
      bootstrapProcessed: 0,
      bootstrapTotalEstimated: null,
      bootstrapRunId: null,
      bootstrapLastTriggerSource: triggerSource,
    };

    // --- Step 1: Acquire heartbeat instance ID
    await heartbeat.acquireInstance();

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

        await vaultSyncState.updateOne(
          { _id: 'singleton' },
          {
            $set: {
              ...newRunFields,
              bootstrapState: result.next,
              bootstrapCompletedAt: null,
              bootstrapLastError: null,
              bootstrapRetryAttempts: currentRetryAttempts,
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
              ...newRunFields,
              bootstrapState: toRunning.next,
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
              ...newRunFields,
              bootstrapState: toRunning.next,
              bootstrapLastError: null,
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
              ...newRunFields,
              bootstrapState: result.next,
              bootstrapCompletedAt: null,
              bootstrapLastError: null,
              bootstrapRetryAttempts: currentRetryAttempts,
            },
          },
          { upsert: true },
        );
      }

      if (forceWipe) {
        await createActivity?.({
          action: ACTION_FORCE_WARNING_ACTIVE,
          user: null,
          ip: '127.0.0.1',
        });
      }
    }

    // Signal the synchronous handshake point. State is now 'running' in the
    // DB, so the gateway already answers 503 for any clone. Callers awaiting
    // `onRunning` (typically an HTTP route returning 202) can now respond;
    // whatever happens next shows up in bootstrapState.
    onRunning?.();

    await createActivity?.({
      action: ACTION_BOOTSTRAP_STARTED,
      user: null,
      ip: '127.0.0.1',
      data: { triggerSource, forceWipe },
    });

    heartbeat.refresh();

    try {
      // --- Step 3: Hand the whole rebuild to vault-manager
      const runId = await startRebuild();
      onWaiting?.();
      if (runId == null) {
        return;
      }
      // --- Step 4: Wait for vault-manager's record of the run
      await waitForRun(runId);
    } finally {
      heartbeat.stop();
    }
  }

  /**
   * Writes the rebuild instruction and moves to waiting for its run. Returns
   * the run id, or null after recording the bootstrap as failed: only a
   * failure before the wait ends the bootstrap here.
   */
  async function startRebuild(): Promise<string | null> {
    const runId = crypto.randomUUID();
    try {
      const written = await writeInstruction({
        op: 'rebuild',
        payload: { runId },
      });
      if (!written) {
        const lastError = 'Failed to write the rebuild instruction';
        logger.error({ runId }, lastError);
        await recordFailure(lastError);
        return null;
      }
      await vaultSyncState.updateOne(
        { _id: 'singleton' },
        { $set: { bootstrapState: 'verifying', bootstrapRunId: runId } },
      );
      return runId;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      logger.error({ error }, 'Bootstrap threw an error');
      await recordFailure(errorMessage);
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // Public interface
  // -------------------------------------------------------------------------

  async function resolveAndRun(opts: {
    triggerSource: TriggerSource;
    onRunning?: () => void;
    onWaiting?: () => void;
  }): Promise<void> {
    const { triggerSource, onRunning, onWaiting } = opts;

    // Read current persisted state
    const doc = await readSingleton(vaultSyncState);
    const currentState: BootstrapState = doc?.bootstrapState ?? 'pending';

    // A forced run starts a new rebuild; any other one finishes waiting first.
    if (
      triggerSource === 'env-true' &&
      (await resumeWaitingIfLeft(doc, onWaiting))
    ) {
      return;
    }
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
      onWaiting,
    });
  }

  // One run at a time in this process: a second one would share the heartbeat
  // and race the first one's final state write.
  let inFlight = false;
  async function runExclusively(run: () => Promise<unknown>): Promise<void> {
    if (inFlight) {
      throw new BootstrapAlreadyRunningError();
    }
    inFlight = true;
    try {
      await run();
    } finally {
      inFlight = false;
    }
  }

  return {
    async bootstrap(opts: {
      triggerSource: TriggerSource;
      onRunning?: () => void;
    }): Promise<void> {
      await runExclusively(() => resolveAndRun(opts));
    },

    async initOnStartup(opts?: { onWaiting?: () => void }): Promise<void> {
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

      await runExclusively(() =>
        resolveAndRun({
          triggerSource: 'env-true',
          onWaiting: opts?.onWaiting,
        }),
      );
    },

    async resumeWaiting(): Promise<void> {
      await runExclusively(async () =>
        resumeWaitingIfLeft(await readSingleton(vaultSyncState)),
      );
    },

    async getStatus(): Promise<ResilienceStatus> {
      const doc = await readSingleton(vaultSyncState);

      if (doc == null) {
        return {
          bootstrap: {
            state: 'pending',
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
      stopped = true;
      heartbeat.stop();
      return Promise.resolve();
    },
  };
}
