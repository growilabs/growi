/**
 * bootstrap-runner.spec.ts
 *
 * Unit tests for BootstrapRunner. All external I/O is injected: the sync state
 * is an in-memory document, the instruction writer and the run record are
 * fakes standing in for vault-manager.
 */

import type {
  VaultInstruction,
  VaultReconcileRunView,
} from '@growi/core/dist/interfaces/vault';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { BootstrapRunner, BootstrapRunnerDeps } from '../bootstrap-runner';
import {
  BootstrapAlreadyRunningError,
  createBootstrapRunner,
} from '../bootstrap-runner';
import type { BootstrapState } from '../bootstrap-state-machine';

// ---------------------------------------------------------------------------
// In-memory sync state
// ---------------------------------------------------------------------------

type SyncState = {
  bootstrapState: BootstrapState;
  bootstrapStartedAt: Date | null;
  bootstrapCompletedAt: Date | null;
  bootstrapTotalEstimated: number | null;
  bootstrapProcessed: number;
  bootstrapLastError: string | null;
  bootstrapInstanceId: string | null;
  bootstrapHeartbeatAt: Date | null;
  bootstrapLastTriggerSource:
    | 'env-true'
    | 'env-force'
    | 'admin-force-wipe'
    | null;
  bootstrapRetryAttempts: number;
  bootstrapRetryNextAt: Date | null;
  bootstrapRetryAborted: boolean;
  bootstrapRunId: string | null;
};

const defaultState = (): SyncState => ({
  bootstrapState: 'pending',
  bootstrapStartedAt: null,
  bootstrapCompletedAt: null,
  bootstrapTotalEstimated: null,
  bootstrapProcessed: 0,
  bootstrapLastError: null,
  bootstrapInstanceId: null,
  bootstrapHeartbeatAt: new Date(),
  bootstrapLastTriggerSource: null,
  bootstrapRetryAttempts: 0,
  bootstrapRetryNextAt: null,
  bootstrapRetryAborted: false,
  bootstrapRunId: null,
});

/**
 * A singleton document held in memory. `updateOne` honours the filter's
 * fields, as the runner relies on conditional writes.
 */
function createSyncStateStore(initial: Partial<SyncState> | null) {
  let doc: SyncState | null =
    initial == null ? null : { ...defaultState(), ...initial };

  const matches = (filter: Record<string, unknown>): boolean =>
    doc != null &&
    Object.entries(filter).every(
      ([key, value]) =>
        key === '_id' || (doc as Record<string, unknown>)[key] === value,
    );

  const model = {
    findOne: vi.fn(() => ({
      lean: () =>
        Promise.resolve(doc == null ? null : { ...doc, _id: 'singleton' }),
    })),
    findOneAndUpdate: vi.fn(
      (_filter: object, update: { $setOnInsert?: Partial<SyncState> }) => {
        doc ??= { ...defaultState(), ...update.$setOnInsert };
        return Promise.resolve({ ...doc });
      },
    ),
    updateOne: vi.fn(
      (
        filter: Record<string, unknown>,
        update: { $set?: Partial<SyncState> },
        options?: { upsert?: boolean },
      ) => {
        if (doc == null && options?.upsert === true) {
          doc = defaultState();
        }
        if (!matches(filter)) {
          return Promise.resolve({ matchedCount: 0 });
        }
        doc = { ...(doc as SyncState), ...update.$set };
        return Promise.resolve({ matchedCount: 1 });
      },
    ),
  };

  return {
    model,
    read: (): SyncState => {
      if (doc == null) throw new Error('no sync state document');
      return doc;
    },
  };
}

// ---------------------------------------------------------------------------
// Fake vault-manager: the run record of each rebuild instruction
// ---------------------------------------------------------------------------

type RunOutcome =
  | { readonly status: 'running'; readonly placedPageCount?: number }
  | { readonly status: 'done'; readonly placedPageCount?: number }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'absent' };

const toView = (
  runId: string,
  outcome: RunOutcome,
): VaultReconcileRunView | null => {
  const common = {
    runId,
    scope: { kind: 'all' } as const,
    isRebuild: true,
    placedPageCount:
      'placedPageCount' in outcome ? (outcome.placedPageCount ?? 0) : 0,
    startedAt: new Date(),
  };
  switch (outcome.status) {
    case 'absent':
      return null;
    case 'running':
      return { ...common, status: 'running' };
    case 'done':
      return { ...common, status: 'done', completedAt: new Date() };
    case 'failed':
      return {
        ...common,
        status: 'failed',
        completedAt: new Date(),
        failure: { kind: 'error', message: outcome.message },
      };
  }
};

// ---------------------------------------------------------------------------
// Runner setup
// ---------------------------------------------------------------------------

function createTestRunner(
  initialState: Partial<SyncState> | null = {},
  options: {
    bootstrapOnStartEnv?: 'true' | 'false' | 'force';
    /** How vault-manager's record of any run reads; defaults to done. */
    runOutcome?: RunOutcome;
    writeInstruction?: BootstrapRunnerDeps['writeInstruction'];
  } = {},
) {
  const store = createSyncStateStore(initialState);
  const outcome: { current: RunOutcome } = {
    current: options.runOutcome ?? { status: 'done' },
  };
  // The rebuild instruction waits for vault-manager until a test ends it.
  const isRebuildPending = vi.fn<BootstrapRunnerDeps['isRebuildPending']>(() =>
    Promise.resolve(true),
  );

  const writeInstruction = vi.fn(
    options.writeInstruction ??
      ((_instruction: VaultInstruction) => Promise.resolve(true)),
  );
  const vaultReconcileRun = mock<BootstrapRunnerDeps['vaultReconcileRun']>();
  vaultReconcileRun.findByRunId.mockImplementation((runId) =>
    Promise.resolve(toView(runId, outcome.current)),
  );
  const createActivity = vi.fn<
    NonNullable<BootstrapRunnerDeps['createActivity']>
  >(() => Promise.resolve(undefined));

  const runner: BootstrapRunner = createBootstrapRunner({
    // The in-memory store implements only what the runner calls; the Mongoose
    // query types it stands in for are not worth reproducing here.
    vaultSyncState:
      store.model as unknown as BootstrapRunnerDeps['vaultSyncState'],
    writeInstruction,
    vaultReconcileRun,
    isRebuildPending,
    retryConfig: { maxAttempts: 3, baseBackoffMs: 100, maxBackoffMs: 1000 },
    heartbeatIntervalMs: 60_000,
    heartbeatStaleMs: 120_000,
    createActivity,
    getBootstrapOnStartEnv: () => options.bootstrapOnStartEnv ?? 'false',
    runPollIntervalMs: 1,
  });

  const writtenOps = (): string[] =>
    writeInstruction.mock.calls.map(([instruction]) => instruction.op);
  const writtenRunId = (): string | undefined => {
    const instruction = writeInstruction.mock.calls.at(-1)?.[0];
    return instruction?.op === 'rebuild'
      ? instruction.payload.runId
      : undefined;
  };
  const actions = (): string[] =>
    createActivity.mock.calls.map(([data]) => data.action);

  return {
    state: store.read,
    syncStateModel: store.model,
    outcome,
    isRebuildPending,
    writeInstruction,
    writtenOps,
    writtenRunId,
    vaultReconcileRun,
    createActivity,
    actions,
    runner,
  };
}

/**
 * Makes the first sync-state write whose `$set` matches `isTarget` reject, as
 * a transient database error would; later writes go through.
 */
const failWriteOnce = (
  model: ReturnType<typeof createSyncStateStore>['model'],
  isTarget: (set: Partial<SyncState>) => boolean,
): void => {
  const write = model.updateOne.getMockImplementation();
  let failed = false;
  model.updateOne.mockImplementation((filter, update, options) => {
    if (!failed && update.$set != null && isTarget(update.$set)) {
      failed = true;
      return Promise.reject(new Error('transient write failure'));
    }
    if (write == null) throw new Error('no updateOne implementation');
    return write(filter, update, options);
  });
};

/** Resolves once the runner has moved to waiting on a run. */
const waitUntilWaiting = (state: () => SyncState): Promise<void> =>
  vi.waitFor(() => {
    expect(state().bootstrapState).toBe('verifying');
  });

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('BootstrapRunner', () => {
  let toStop: BootstrapRunner | undefined;
  const track = <T extends { runner: BootstrapRunner }>(setup: T): T => {
    toStop = setup.runner;
    return setup;
  };

  afterEach(async () => {
    await toStop?.stop();
    toStop = undefined;
    vi.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // Starting a run: one rebuild instruction, whatever the start path
  // -------------------------------------------------------------------------

  describe('starting a run', () => {
    it.each([
      {
        name: 'env=true from pending',
        initial: { bootstrapState: 'pending' as const },
        triggerSource: 'env-true' as const,
      },
      {
        name: 'env=force from done',
        initial: { bootstrapState: 'done' as const },
        triggerSource: 'env-force' as const,
      },
      {
        name: 'admin wipe from done',
        initial: { bootstrapState: 'done' as const },
        triggerSource: 'admin-force-wipe' as const,
      },
      {
        name: 'env=true retrying a failed run',
        initial: {
          bootstrapState: 'failed' as const,
          bootstrapRetryAttempts: 1,
        },
        triggerSource: 'env-true' as const,
      },
      {
        name: 'env=true resuming a stale running run',
        initial: {
          bootstrapState: 'running' as const,
          bootstrapHeartbeatAt: new Date(Date.now() - 600_000),
        },
        triggerSource: 'env-true' as const,
      },
    ])('$name: writes exactly one rebuild instruction and ends done with the run', async ({
      initial,
      triggerSource,
    }) => {
      const { state, writtenOps, writtenRunId, runner } = track(
        createTestRunner(initial, {
          runOutcome: { status: 'done', placedPageCount: 7 },
        }),
      );

      await runner.bootstrap({ triggerSource });

      expect(writtenOps()).toEqual(['rebuild']);
      expect(state()).toMatchObject({
        bootstrapState: 'done',
        bootstrapRunId: writtenRunId(),
        bootstrapProcessed: 7,
        bootstrapRetryAttempts: 0,
        bootstrapRetryAborted: false,
      });
      expect(state().bootstrapCompletedAt).toBeInstanceOf(Date);
    });

    it('gives every run a new run id', async () => {
      const { writeInstruction, runner } = track(
        createTestRunner({ bootstrapState: 'done' }),
      );

      await runner.bootstrap({ triggerSource: 'admin-force-wipe' });
      await runner.bootstrap({ triggerSource: 'admin-force-wipe' });

      const runIds = writeInstruction.mock.calls.map(([instruction]) =>
        instruction.op === 'rebuild' ? instruction.payload.runId : null,
      );
      expect(new Set(runIds).size).toBe(2);
    });

    it('records the forced-run warning activity for a forced run', async () => {
      const { actions, runner } = track(
        createTestRunner({ bootstrapState: 'done' }),
      );

      await runner.bootstrap({ triggerSource: 'env-force' });

      expect(actions()).toContain('vault.resilience.force-warning-active');
    });

    it('does not start a run when env=true finds the bootstrap done', async () => {
      const { state, writtenOps, runner } = track(
        createTestRunner({ bootstrapState: 'done' }),
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(writtenOps()).toEqual([]);
      expect(state().bootstrapState).toBe('done');
    });
  });

  // -------------------------------------------------------------------------
  // Waiting for the run
  // -------------------------------------------------------------------------

  describe('waiting for the run', () => {
    it('waits in verifying while the run is absent or running, showing its progress', async () => {
      const { state, outcome, runner } = track(
        createTestRunner(
          { bootstrapState: 'pending' },
          {
            runOutcome: { status: 'absent' },
          },
        ),
      );

      const bootstrapped = runner.bootstrap({ triggerSource: 'env-true' });
      await waitUntilWaiting(state);

      outcome.current = { status: 'running', placedPageCount: 4 };
      await vi.waitFor(() => {
        expect(state().bootstrapProcessed).toBe(4);
      });
      expect(state().bootstrapState).toBe('verifying');

      outcome.current = { status: 'done', placedPageCount: 9 };
      await bootstrapped;
      expect(state()).toMatchObject({
        bootstrapState: 'done',
        bootstrapProcessed: 9,
      });
    });

    it('ends failed, keeping the failure as the last error, when the run fails', async () => {
      const { state, actions, runner } = track(
        createTestRunner(
          { bootstrapState: 'pending' },
          {
            runOutcome: { status: 'failed', message: 'disk full' },
          },
        ),
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state().bootstrapState).toBe('failed');
      expect(state().bootstrapLastError).toContain('disk full');
      expect(actions()).toContain('vault.resilience.bootstrap-failed');
    });

    it('ends failed when vault-manager ended the instruction without recording a run (an older vault-manager abandons an unknown op)', async () => {
      const { state, isRebuildPending, actions, runner } = track(
        createTestRunner(
          { bootstrapState: 'pending' },
          {
            runOutcome: { status: 'absent' },
          },
        ),
      );
      isRebuildPending.mockResolvedValue(false);

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state().bootstrapState).toBe('failed');
      expect(state().bootstrapLastError).toContain('without recording its run');
      expect(actions()).toContain('vault.resilience.bootstrap-failed');
    });

    it('reads the run again when the instruction ended right after the first read, and ends done', async () => {
      const { state, outcome, isRebuildPending, runner } = track(
        createTestRunner(
          { bootstrapState: 'pending' },
          {
            runOutcome: { status: 'absent' },
          },
        ),
      );
      // vault-manager records the run and marks the instruction processed
      // between the two reads.
      isRebuildPending.mockImplementation(() => {
        outcome.current = { status: 'done', placedPageCount: 1 };
        return Promise.resolve(false);
      });

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state().bootstrapState).toBe('done');
    });

    it('keeps waiting when writing the progress fails once, and ends done with the run', async () => {
      const { state, syncStateModel, outcome, runner } = track(
        createTestRunner(
          { bootstrapState: 'pending' },
          {
            runOutcome: { status: 'absent' },
          },
        ),
      );
      failWriteOnce(
        syncStateModel,
        (set) => set.bootstrapProcessed === 3 && set.bootstrapState == null,
      );
      const bootstrapped = runner.bootstrap({ triggerSource: 'env-true' });
      await waitUntilWaiting(state);

      outcome.current = { status: 'running', placedPageCount: 3 };
      await vi.waitFor(() => {
        expect(state().bootstrapProcessed).toBe(3);
      });
      expect(state().bootstrapState).toBe('verifying');

      outcome.current = { status: 'done', placedPageCount: 5 };
      await bootstrapped;
      expect(state().bootstrapState).toBe('done');
    });

    it('retries ending the bootstrap when that write fails once', async () => {
      const { state, syncStateModel, runner } = track(
        createTestRunner({ bootstrapState: 'pending' }),
      );
      failWriteOnce(syncStateModel, (set) => set.bootstrapState === 'done');

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state().bootstrapState).toBe('done');
    });

    it('keeps waiting when reading the run fails once', async () => {
      const { state, vaultReconcileRun, runner } = track(
        createTestRunner({ bootstrapState: 'pending' }),
      );
      vaultReconcileRun.findByRunId.mockRejectedValueOnce(
        new Error('connection reset'),
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state().bootstrapState).toBe('done');
    });

    it('leaves the state alone when a newer run replaced the one it waited on', async () => {
      const { state, syncStateModel, outcome, runner } = track(
        createTestRunner(
          { bootstrapState: 'pending' },
          {
            runOutcome: { status: 'absent' },
          },
        ),
      );
      const bootstrapped = runner.bootstrap({ triggerSource: 'env-true' });
      await waitUntilWaiting(state);

      await syncStateModel.updateOne(
        { _id: 'singleton' },
        { $set: { bootstrapRunId: 'newer-run' } },
      );
      outcome.current = { status: 'failed', message: 'superseded' };
      await bootstrapped;

      expect(state()).toMatchObject({
        bootstrapState: 'verifying',
        bootstrapRunId: 'newer-run',
      });
    });

    it('stops waiting when stopped, without ending the bootstrap', async () => {
      const { state, runner } = createTestRunner(
        { bootstrapState: 'pending' },
        { runOutcome: { status: 'running' } },
      );
      const bootstrapped = runner.bootstrap({ triggerSource: 'env-true' });
      await waitUntilWaiting(state);

      await runner.stop();
      await bootstrapped;

      expect(state().bootstrapState).toBe('verifying');
    });
  });

  // -------------------------------------------------------------------------
  // A rebuild instruction that cannot be written
  // -------------------------------------------------------------------------

  describe('when the rebuild instruction cannot be written', () => {
    it.each([
      { name: 'the writer gives up', write: () => Promise.resolve(false) },
      {
        name: 'the writer rejects',
        write: () => Promise.reject(new Error('logger broke')),
      },
    ])('$name: ends failed after signalling running, and waits for nothing', async ({
      write,
    }) => {
      const onRunning = vi.fn();
      const { state, actions, vaultReconcileRun, runner } = track(
        createTestRunner(
          { bootstrapState: 'done' },
          { writeInstruction: write },
        ),
      );

      await runner.bootstrap({ triggerSource: 'admin-force-wipe', onRunning });

      expect(onRunning).toHaveBeenCalledOnce();
      expect(state().bootstrapState).toBe('failed');
      expect(state().bootstrapLastError).toEqual(expect.any(String));
      expect(state().bootstrapRunId).toBeNull();
      expect(actions()).toContain('vault.resilience.bootstrap-failed');
      expect(vaultReconcileRun.findByRunId).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // An activity that cannot be recorded before the rebuild starts
  // -------------------------------------------------------------------------

  describe('when an activity cannot be recorded before the rebuild starts', () => {
    const error = new Error('activity could not be saved');

    it.each([
      'env-true',
      'admin-force-wipe',
    ] as const)('ends failed after signalling running when the started activity is lost (%s)', async (triggerSource) => {
      const { state, actions, createActivity, writtenOps, runner } = track(
        createTestRunner(),
      );
      createActivity.mockImplementation(async ({ action }) => {
        if (action === 'vault.resilience.bootstrap-started') throw error;
      });
      const onRunning = vi.fn();

      await runner.bootstrap({ triggerSource, onRunning });

      expect(onRunning).toHaveBeenCalledOnce();
      expect(state().bootstrapState).toBe('failed');
      expect(state().bootstrapLastError).toBe(error.message);
      expect(actions()).toContain('vault.resilience.bootstrap-failed');
      expect(writtenOps()).toEqual([]);
    });

    it.each([
      'env-force',
      'admin-force-wipe',
    ] as const)('ends failed and rejects without signalling running when the forced-run warning is lost (%s)', async (triggerSource) => {
      const { state, actions, createActivity, writtenOps, runner } = track(
        createTestRunner(),
      );
      createActivity.mockImplementation(async ({ action }) => {
        if (action === 'vault.resilience.force-warning-active') throw error;
      });
      const onRunning = vi.fn();

      await expect(runner.bootstrap({ triggerSource, onRunning })).rejects.toBe(
        error,
      );

      expect(onRunning).not.toHaveBeenCalled();
      expect(state().bootstrapState).toBe('failed');
      expect(state().bootstrapLastError).toBe(error.message);
      expect(actions()).toContain('vault.resilience.bootstrap-failed');
      expect(writtenOps()).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Restart while waiting (requirement 7.4)
  // -------------------------------------------------------------------------

  describe('restart while waiting', () => {
    const leftWaiting = {
      bootstrapState: 'verifying' as const,
      bootstrapRunId: 'run-before-restart',
      bootstrapHeartbeatAt: new Date(Date.now() - 600_000),
    };

    it('initOnStartup resumes only the wait: no instruction, done with the run', async () => {
      const { state, writtenOps, vaultReconcileRun, runner } = track(
        createTestRunner(leftWaiting),
      );

      await runner.initOnStartup();

      expect(writtenOps()).toEqual([]);
      expect(vaultReconcileRun.findByRunId).toHaveBeenCalledWith(
        'run-before-restart',
      );
      expect(state().bootstrapState).toBe('done');
    });

    it('initOnStartup signals waiting before the run ends', async () => {
      const { state, outcome, runner } = track(
        createTestRunner(leftWaiting, { runOutcome: { status: 'running' } }),
      );
      const onWaiting = vi.fn();

      const started = runner.initOnStartup({ onWaiting });
      await vi.waitFor(() => {
        expect(onWaiting).toHaveBeenCalledOnce();
      });
      expect(state().bootstrapState).toBe('verifying');

      outcome.current = { status: 'done' };
      await started;
      expect(state().bootstrapState).toBe('done');
    });

    it('resumeWaiting resumes the wait and refreshes the heartbeat', async () => {
      const { state, writtenOps, runner } = track(
        createTestRunner(leftWaiting, {
          runOutcome: { status: 'failed', message: 'boom' },
        }),
      );

      await runner.resumeWaiting();

      expect(writtenOps()).toEqual([]);
      expect(state().bootstrapState).toBe('failed');
      expect(state().bootstrapHeartbeatAt?.getTime()).toBeGreaterThan(
        leftWaiting.bootstrapHeartbeatAt.getTime(),
      );
    });

    it('resumeWaiting keeps waiting through a failed write and ends with the run', async () => {
      const { state, syncStateModel, outcome, runner } = track(
        createTestRunner(leftWaiting, {
          runOutcome: { status: 'running', placedPageCount: 2 },
        }),
      );
      failWriteOnce(syncStateModel, (set) => set.bootstrapProcessed === 2);

      const resumed = runner.resumeWaiting();
      await vi.waitFor(() => {
        expect(state().bootstrapProcessed).toBe(2);
      });
      expect(state().bootstrapState).toBe('verifying');

      outcome.current = { status: 'done', placedPageCount: 2 };
      await resumed;
      expect(state().bootstrapState).toBe('done');
    });

    it('a forced run starts a new rebuild instead of resuming', async () => {
      const { state, writtenOps, writtenRunId, runner } = track(
        createTestRunner(leftWaiting),
      );

      await runner.bootstrap({ triggerSource: 'env-force' });

      expect(writtenOps()).toEqual(['rebuild']);
      expect(state().bootstrapRunId).toBe(writtenRunId());
      expect(state().bootstrapRunId).not.toBe('run-before-restart');
    });

    it.each([
      { name: 'done', initial: { bootstrapState: 'done' as const } },
      {
        name: 'verifying without a run id',
        initial: { bootstrapState: 'verifying' as const },
      },
    ])('resumeWaiting does nothing when the state is $name', async ({
      initial,
    }) => {
      const { state, writtenOps, vaultReconcileRun, runner } = track(
        createTestRunner(initial),
      );

      await runner.resumeWaiting();

      expect(writtenOps()).toEqual([]);
      expect(vaultReconcileRun.findByRunId).not.toHaveBeenCalled();
      expect(state().bootstrapState).toBe(initial.bootstrapState);
    });
  });

  // -------------------------------------------------------------------------
  // One run at a time and the running handshake
  // -------------------------------------------------------------------------

  describe('one run at a time', () => {
    it('refuses to start a second run while one is waiting, and leaves the first one waiting', async () => {
      const { state, runner } = track(
        createTestRunner(
          { bootstrapState: 'pending' },
          {
            runOutcome: { status: 'running' },
          },
        ),
      );
      void runner.bootstrap({ triggerSource: 'env-true' });
      await waitUntilWaiting(state);

      await expect(
        runner.bootstrap({ triggerSource: 'admin-force-wipe' }),
      ).rejects.toBeInstanceOf(BootstrapAlreadyRunningError);
      expect(state().bootstrapState).toBe('verifying');
      expect(state().bootstrapLastTriggerSource).toBe('env-true');
    });
  });

  describe('onRunning callback', () => {
    it('fires once state running is committed, before the instruction is written', async () => {
      const { state, writeInstruction, runner } = track(
        createTestRunner({ bootstrapState: 'pending' }),
      );
      let stateAtCallback: string | null = null;
      let writesAtCallback = -1;
      const onRunning = vi.fn(() => {
        stateAtCallback = state().bootstrapState;
        writesAtCallback = writeInstruction.mock.calls.length;
      });

      await runner.bootstrap({ triggerSource: 'env-true', onRunning });

      expect(onRunning).toHaveBeenCalledOnce();
      expect(stateAtCallback).toBe('running');
      expect(writesAtCallback).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Retry policy (unchanged by the rebuild)
  // -------------------------------------------------------------------------

  describe('retry policy', () => {
    it('transitions to escalated when the retry budget is exhausted', async () => {
      const { state, writtenOps, runner } = track(
        createTestRunner({
          bootstrapState: 'failed',
          bootstrapRetryAttempts: 3,
        }),
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state().bootstrapState).toBe('escalated');
      expect(writtenOps()).toEqual([]);
    });

    it('does not retry when auto-retry was aborted', async () => {
      const { state, writtenOps, runner } = track(
        createTestRunner({
          bootstrapState: 'failed',
          bootstrapRetryAttempts: 2,
          bootstrapRetryAborted: true,
        }),
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state().bootstrapState).toBe('failed');
      expect(writtenOps()).toEqual([]);
    });

    it('abortAutoRetry sets the abort flag, clears the schedule and downgrades escalated to failed', async () => {
      const { state, runner } = track(
        createTestRunner({
          bootstrapState: 'escalated',
          bootstrapRetryAttempts: 5,
          bootstrapRetryNextAt: new Date(Date.now() + 60_000),
        }),
      );

      await runner.abortAutoRetry();

      expect(state()).toMatchObject({
        bootstrapState: 'failed',
        bootstrapRetryAborted: true,
        bootstrapRetryNextAt: null,
        bootstrapRetryAttempts: 0,
      });
    });
  });

  // -------------------------------------------------------------------------
  // getStatus
  // -------------------------------------------------------------------------

  describe('getStatus()', () => {
    it('returns the pending defaults when no doc exists', async () => {
      const { runner } = track(createTestRunner(null));

      const status = await runner.getStatus();

      expect(status).toEqual({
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
        lastTriggerSource: null,
        forceWarningActive: false,
      });
    });

    it('reports the placed page count of the run as processed', async () => {
      const { runner } = track(
        createTestRunner({ bootstrapState: 'done', bootstrapProcessed: 42 }),
      );

      const status = await runner.getStatus();

      expect(status.bootstrap.processed).toBe(42);
    });

    it('populates RetryStatus when retry fields are set', async () => {
      const nextAt = new Date(Date.now() + 30_000);
      const { runner } = track(
        createTestRunner({
          bootstrapState: 'retrying',
          bootstrapRetryAttempts: 2,
          bootstrapRetryNextAt: nextAt,
          bootstrapLastError: 'timeout',
        }),
      );

      const status = await runner.getStatus();

      expect(status.retry).toEqual({
        attemptNo: 2,
        nextAttemptAt: nextAt,
        lastError: 'timeout',
        aborted: false,
      });
    });

    it.each([
      { last: 'env-force' as const, env: 'force' as const, expected: true },
      { last: 'env-force' as const, env: 'true' as const, expected: false },
      { last: 'env-force' as const, env: 'false' as const, expected: false },
      {
        last: 'admin-force-wipe' as const,
        env: 'force' as const,
        expected: false,
      },
    ])('forceWarningActive is $expected when the last trigger was $last and env is $env', async ({
      last,
      env,
      expected,
    }) => {
      const { runner } = track(
        createTestRunner(
          { bootstrapLastTriggerSource: last, bootstrapState: 'done' },
          { bootstrapOnStartEnv: env },
        ),
      );

      const status = await runner.getStatus();

      expect(status.forceWarningActive).toBe(expected);
    });
  });

  // -------------------------------------------------------------------------
  // getStatus — runner liveness (threshold 120s in this fixture)
  // -------------------------------------------------------------------------

  describe('getStatus() — runner liveness (isStaleRunner)', () => {
    it.each([
      { state: 'running' as const, ageMs: 119_000, expected: false },
      { state: 'running' as const, ageMs: 121_000, expected: true },
      { state: 'verifying' as const, ageMs: 600_000, expected: true },
      { state: 'done' as const, ageMs: 86_400_000, expected: false },
      { state: 'failed' as const, ageMs: 86_400_000, expected: false },
      { state: 'escalated' as const, ageMs: 86_400_000, expected: false },
      { state: 'pending' as const, ageMs: 86_400_000, expected: false },
    ])('is $expected for $state with a heartbeat $ageMs ms old', async ({
      state,
      ageMs,
      expected,
    }) => {
      const { runner } = track(
        createTestRunner({
          bootstrapState: state,
          bootstrapHeartbeatAt: new Date(Date.now() - ageMs),
        }),
      );

      const status = await runner.getStatus();

      expect(status.bootstrap.isStaleRunner).toBe(expected);
    });

    it('is true for a running bootstrap that never wrote a heartbeat', async () => {
      const { runner } = track(
        createTestRunner({
          bootstrapState: 'running',
          bootstrapHeartbeatAt: null,
        }),
      );

      const status = await runner.getStatus();

      expect(status.bootstrap.isStaleRunner).toBe(true);
    });

    it('exposes the raw heartbeat timestamp so operators can see how old it is', async () => {
      const heartbeatAt = new Date('2026-06-16T13:10:30.008Z');
      const { runner } = track(
        createTestRunner({
          bootstrapState: 'running',
          bootstrapHeartbeatAt: heartbeatAt,
        }),
      );

      const status = await runner.getStatus();

      expect(status.bootstrap.heartbeatAt).toEqual(heartbeatAt);
    });
  });

  // -------------------------------------------------------------------------
  // initOnStartup()
  // -------------------------------------------------------------------------

  describe('initOnStartup()', () => {
    it('creates the singleton and bootstraps when no document exists', async () => {
      const { state, writtenOps, runner } = track(createTestRunner(null));

      await runner.initOnStartup();

      expect(writtenOps()).toEqual(['rebuild']);
      expect(state().bootstrapState).toBe('done');
    });

    it('signals waiting once the run waits for vault-manager', async () => {
      const { state, runner } = track(
        createTestRunner(
          { bootstrapState: 'pending' },
          {
            runOutcome: { status: 'running' },
          },
        ),
      );
      let stateAtWaiting: string | null = null;

      void runner.initOnStartup({
        onWaiting: () => {
          stateAtWaiting = state().bootstrapState;
        },
      });

      await vi.waitFor(() => {
        expect(stateAtWaiting).toBe('verifying');
      });
    });

    it('does not bootstrap when state is done', async () => {
      const { state, writtenOps, runner } = track(
        createTestRunner({ bootstrapState: 'done' }),
      );

      await runner.initOnStartup();

      expect(writtenOps()).toEqual([]);
      expect(state().bootstrapState).toBe('done');
    });
  });
});
