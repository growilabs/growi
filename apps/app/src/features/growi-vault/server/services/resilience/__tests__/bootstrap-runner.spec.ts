/**
 * bootstrap-runner.spec.ts
 *
 * Unit tests for BootstrapRunner (Task 4.2).
 * All external I/O is mocked via dependency injection — no real MongoDB.
 */

import { PageGrant } from '@growi/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type MockProxy, mock } from 'vitest-mock-extended';

import type { Admission, RenameGate } from '../../rename-gate';
import type { PageGrantState } from '../../vault-namespace-mapper';
import type { VaultResilienceLayer } from '../bootstrap-runner';
import {
  BootstrapAlreadyRunningError,
  createBootstrapRunner,
} from '../bootstrap-runner';

// ---------------------------------------------------------------------------
// Helpers — mock factory
// ---------------------------------------------------------------------------

function makeObjectId(hex: string) {
  // Returns a minimal object that behaves like a Mongoose ObjectId
  return {
    toString: () => hex,
    toHexString: () => hex,
  };
}

const FAKE_ID_A = makeObjectId('000000000000000000000001');
const FAKE_ID_B = makeObjectId('000000000000000000000002');

// ---------------------------------------------------------------------------
// Mock state builder
// ---------------------------------------------------------------------------

type MockState = {
  bootstrapState:
    | 'pending'
    | 'running'
    | 'verifying'
    | 'done'
    | 'failed'
    | 'retrying'
    | 'escalated';
  bootstrapCursor: object | null;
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
  bootstrapStreamSnapshotMaxId: object | null;
  driftLastWatermark: Date | null;
  driftLastSweepAt: Date | null;
  driftDetectedSinceBoot: number;
  driftRepairsEmittedSinceBoot: number;
  driftLastError: string | null;
};

function makeDefaultState(): MockState {
  return {
    bootstrapState: 'pending',
    bootstrapCursor: null,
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
    bootstrapStreamSnapshotMaxId: null,
    driftLastWatermark: null,
    driftLastSweepAt: null,
    driftDetectedSinceBoot: 0,
    driftRepairsEmittedSinceBoot: 0,
    driftLastError: null,
  };
}

// ---------------------------------------------------------------------------
// Mock page stream
// ---------------------------------------------------------------------------

function makePageDoc(id: { toString(): string }, path: string) {
  return {
    _id: id,
    path,
    status: 'published',
    revision: id, // non-null revision
  };
}

function makeCursor(pages: object[]) {
  let idx = 0;
  return {
    [Symbol.asyncIterator]() {
      return {
        next: async () => {
          if (idx < pages.length) {
            return { value: pages[idx++], done: false };
          }
          return { value: undefined, done: true };
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// createRunner helper
// ---------------------------------------------------------------------------

interface RunnerSetup {
  state: MockState;
  mockVaultSyncState: {
    findOneAndUpdate: ReturnType<typeof vi.fn>;
    findOne: ReturnType<typeof vi.fn>;
    updateOne: ReturnType<typeof vi.fn>;
  };
  mockVaultInstruction: {
    create: ReturnType<typeof vi.fn>;
    findOne: ReturnType<typeof vi.fn>;
  };
  mockPage: {
    estimatedDocumentCount: ReturnType<typeof vi.fn>;
    find: ReturnType<typeof vi.fn>;
    findOne: ReturnType<typeof vi.fn>;
  };
  mockNamespaceMapper: { computePageNamespaces: ReturnType<typeof vi.fn> };
  mockRenameGate: MockProxy<RenameGate>;
  mockCreateActivity: ReturnType<typeof vi.fn>;
  runner: VaultResilienceLayer;
}

const publicGrant: PageGrantState = {
  grant: PageGrant.GRANT_PUBLIC,
  grantedGroups: [],
  grantedUsers: [],
};

function createTestRunner(
  initialState: Partial<MockState> = {},
  pages: object[] = [],
  options: { bootstrapOnStartEnv?: 'true' | 'false' | 'force' } = {},
): RunnerSetup {
  const state: MockState = { ...makeDefaultState(), ...initialState };

  const mockFindOneAndUpdate = vi.fn().mockImplementation((_q, update) => {
    // Simulate upsert returning current doc merged with $setOnInsert / $set
    if (update.$setOnInsert && state.bootstrapState === 'pending') {
      // Not modifying existing state on setOnInsert when doc exists
    }
    if (update.$set) {
      Object.assign(state, update.$set);
    }
    return Promise.resolve({ ...state });
  });

  const mockFindOne = vi.fn().mockImplementation(() => {
    const lean = () => Promise.resolve({ ...state, _id: 'singleton' });
    return { lean };
  });

  const mockUpdateOne = vi.fn().mockImplementation((_q, update) => {
    if (update.$set) {
      Object.assign(state, update.$set);
    }
    return Promise.resolve({ modifiedCount: 1 });
  });

  const mockVaultSyncState = {
    findOneAndUpdate: mockFindOneAndUpdate,
    findOne: mockFindOne,
    updateOne: mockUpdateOne,
  };

  // Track last created instruction _id (simulating mongo ObjectId)
  let instrCounter = 100;
  const lastInstructionHolder = { id: null as object | null };

  const mockVaultInstructionCreate = vi.fn().mockImplementation((data) => {
    const id = makeObjectId(String(instrCounter++).padStart(24, '0'));
    lastInstructionHolder.id = id;
    return Promise.resolve({ _id: id, ...data });
  });

  const mockVaultInstructionFindOne = vi.fn().mockImplementation(() => {
    // By default simulate vault-manager has already processed the last
    // instruction (processedAt != null) so the completeness check returns
    // immediately. Tests that need to assert the timeout / unprocessed path
    // override this with mockResolvedValueOnce.
    return Promise.resolve(
      lastInstructionHolder.id
        ? { _id: lastInstructionHolder.id, processedAt: new Date() }
        : null,
    );
  });

  const mockVaultInstruction = {
    create: mockVaultInstructionCreate,
    findOne: mockVaultInstructionFindOne,
  };

  const mockEstimatedDocumentCount = vi.fn().mockResolvedValue(pages.length);

  // findOne for snapshot max _id
  const mockPageFindOne = vi.fn().mockImplementation(() => {
    const page = pages[pages.length - 1] ?? null;
    return Promise.resolve(page);
  });

  const mockFind = vi.fn().mockReturnValue({ cursor: () => makeCursor(pages) });

  const mockPage = {
    estimatedDocumentCount: mockEstimatedDocumentCount,
    find: mockFind,
    findOne: mockPageFindOne,
  };

  const mockComputePageNamespaces = vi.fn().mockReturnValue({
    current: ['public'],
  });

  const mockNamespaceMapper = {
    computePageNamespaces: mockComputePageNamespaces,
  };

  const mockCreateActivity = vi.fn().mockResolvedValue(undefined);

  // By default every page is admitted at the path it was read at.
  const mockRenameGate = mock<RenameGate>();
  mockRenameGate.admitMany.mockImplementation((candidates) =>
    Promise.resolve(
      new Map<string, Admission>(
        candidates.map(({ id, path }) => [
          id,
          { kind: 'write', pagePath: path, grantState: publicGrant },
        ]),
      ),
    ),
  );

  const runner = createBootstrapRunner({
    vaultSyncState: mockVaultSyncState as any,
    vaultInstruction: mockVaultInstruction as any,
    pageModel: mockPage as any,
    namespaceMapper: mockNamespaceMapper,
    renameGate: mockRenameGate,
    retryConfig: { maxAttempts: 3, baseBackoffMs: 100, maxBackoffMs: 1000 },
    heartbeatIntervalMs: 60_000,
    heartbeatStaleMs: 120_000,
    // Short verify timeout — existing tests mock findOne to return
    // processedAt=new Date() immediately, so the poll exits on the first
    // iteration. Tests asserting the timeout-failure path still complete
    // well under Vitest's 5s default test timeout.
    verifyTimeoutMsOverride: 1_000,
    createActivity: mockCreateActivity,
    getBootstrapOnStartEnv: () => options.bootstrapOnStartEnv ?? 'false',
  });

  return {
    state,
    mockVaultSyncState,
    mockVaultInstruction,
    mockPage,
    mockNamespaceMapper,
    mockRenameGate,
    mockCreateActivity,
    runner,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('BootstrapRunner', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // (a) env=true + pending → done (full flow)
  // -------------------------------------------------------------------------

  describe('(a) env=true + pending → done', () => {
    it('transitions to done and clears cursor after full stream', async () => {
      const pages = [
        makePageDoc(FAKE_ID_A, '/page-a'),
        makePageDoc(FAKE_ID_B, '/page-b'),
      ];

      const { state, runner } = createTestRunner(
        { bootstrapState: 'pending' },
        pages,
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state.bootstrapState).toBe('done');
      expect(state.bootstrapCursor).toBeNull();
      expect(state.bootstrapCompletedAt).toBeInstanceOf(Date);
      expect(state.bootstrapLastTriggerSource).toBe('env-true');
    });

    it('emits bulk-upsert instructions for streamed pages', async () => {
      const pages = [
        makePageDoc(FAKE_ID_A, '/page-a'),
        makePageDoc(FAKE_ID_B, '/page-b'),
      ];

      const { mockVaultInstruction, runner } = createTestRunner(
        { bootstrapState: 'pending' },
        pages,
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      const createCalls = mockVaultInstruction.create.mock.calls.map(
        (c: any) => c[0].op,
      );
      expect(createCalls).toContain('bulk-upsert');
    });

    it('does NOT emit reset-all for normal start', async () => {
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { mockVaultInstruction, runner } = createTestRunner(
        { bootstrapState: 'pending' },
        pages,
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      const createCalls = mockVaultInstruction.create.mock.calls.map(
        (c: any) => c[0].op,
      );
      expect(createCalls).not.toContain('reset-all');
    });

    it('getStatus returns consistent ResilienceStatus after completion', async () => {
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { runner } = createTestRunner({ bootstrapState: 'pending' }, pages);

      await runner.bootstrap({ triggerSource: 'env-true' });

      const status = await runner.getStatus();
      expect(status.bootstrap.state).toBe('done');
      expect(status.bootstrap.cursor).toBeNull();
      expect(status.lastTriggerSource).toBe('env-true');
    });
  });

  // -------------------------------------------------------------------------
  // (b) env=true + done → no-op (skip action)
  // -------------------------------------------------------------------------

  describe('(b) env=true + done → no-op', () => {
    it('does not modify state when bootstrap is already done', async () => {
      const { state, mockVaultInstruction, runner } = createTestRunner({
        bootstrapState: 'done',
      });

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state.bootstrapState).toBe('done');
      expect(mockVaultInstruction.create).not.toHaveBeenCalled();
    });

    it('getStatus reflects done state unchanged', async () => {
      const completedAt = new Date('2025-01-01');
      const { runner } = createTestRunner({
        bootstrapState: 'done',
        bootstrapCompletedAt: completedAt,
      });

      await runner.bootstrap({ triggerSource: 'env-true' });

      const status = await runner.getStatus();
      expect(status.bootstrap.state).toBe('done');
      expect(status.bootstrap.completedAt).toEqual(completedAt);
    });
  });

  // -------------------------------------------------------------------------
  // (c) env=force + done → reset-all + new bootstrap + forceWarningActive
  // -------------------------------------------------------------------------

  describe('(c) env=force + done → reset-all + new bootstrap', () => {
    it('emits reset-all instruction on force wipe', async () => {
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { mockVaultInstruction, runner } = createTestRunner(
        { bootstrapState: 'done' },
        pages,
      );

      await runner.bootstrap({ triggerSource: 'env-force' });

      const ops = mockVaultInstruction.create.mock.calls.map(
        (c: any) => c[0].op,
      );
      expect(ops).toContain('reset-all');
    });

    it('transitions to done after force wipe bootstrap', async () => {
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { state, runner } = createTestRunner(
        { bootstrapState: 'done' },
        pages,
      );

      await runner.bootstrap({ triggerSource: 'env-force' });

      expect(state.bootstrapState).toBe('done');
      expect(state.bootstrapLastTriggerSource).toBe('env-force');
    });

    it('sets forceWarningActive in status when triggerSource is env-force AND env is still force', async () => {
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { runner } = createTestRunner({ bootstrapState: 'done' }, pages, {
        bootstrapOnStartEnv: 'force',
      });

      await runner.bootstrap({ triggerSource: 'env-force' });

      const status = await runner.getStatus();
      expect(status.forceWarningActive).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // (c-2) force wipe must invalidate the persisted resume cursor immediately
  //
  // A force wipe re-seeds the vault from the first page, so a cursor left over
  // from an earlier run is not a valid resume point. If the wipe run dies
  // before it streams its first page, that stale cursor would survive and the
  // next resume would skip every page below it — leaving those pages missing
  // from the freshly wiped repository while the completeness check still
  // passes.
  // -------------------------------------------------------------------------

  describe('(c-2) force wipe invalidates the persisted cursor', () => {
    it('has cleared the persisted cursor by the time the run is acknowledged as running', async () => {
      const pages = [makePageDoc(FAKE_ID_B, '/page-b')];
      const { state, runner } = createTestRunner(
        { bootstrapState: 'done', bootstrapCursor: FAKE_ID_A },
        pages,
      );

      // onRunning fires right after the state transition is committed and
      // before any page is streamed — the exact window a crash would freeze.
      let cursorWhenRunning: unknown = 'never-captured';
      await runner.bootstrap({
        triggerSource: 'env-force',
        onRunning: () => {
          cursorWhenRunning = state.bootstrapCursor;
        },
      });

      expect(cursorWhenRunning).toBeNull();
    });

    it('does not carry a previous cursor into the page query of the wipe run', async () => {
      const pages = [makePageDoc(FAKE_ID_B, '/page-b')];
      const { mockPage, runner } = createTestRunner(
        { bootstrapState: 'done', bootstrapCursor: FAKE_ID_A },
        pages,
      );

      await runner.bootstrap({ triggerSource: 'env-force' });

      // A wipe re-seeds from page one: no lower bound from the previous cursor.
      const [query] = mockPage.find.mock.calls[0];
      expect(query._id).not.toHaveProperty('$gt');
    });
  });

  // -------------------------------------------------------------------------
  // (d) env=true + failed → resume (no reset-all)
  // -------------------------------------------------------------------------

  describe('(d) env=true + failed → resume from cursor', () => {
    it('resumes from existing cursor without reset-all', async () => {
      const pages = [makePageDoc(FAKE_ID_B, '/page-b')];
      const { mockVaultInstruction, state, runner } = createTestRunner(
        {
          bootstrapState: 'failed',
          bootstrapCursor: FAKE_ID_A,
          bootstrapRetryAttempts: 1,
        },
        pages,
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      const ops = mockVaultInstruction.create.mock.calls.map(
        (c: any) => c[0].op,
      );
      expect(ops).not.toContain('reset-all');
      expect(state.bootstrapState).toBe('done');
    });

    it('clears cursor after successful resume', async () => {
      const pages = [makePageDoc(FAKE_ID_B, '/page-b')];
      const { state, runner } = createTestRunner(
        {
          bootstrapState: 'failed',
          bootstrapCursor: FAKE_ID_A,
          bootstrapRetryAttempts: 0,
        },
        pages,
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state.bootstrapCursor).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // (e) stale running → resume
  // -------------------------------------------------------------------------

  describe('(e) stale running → resume', () => {
    it('resumes when running state has stale heartbeat', async () => {
      const staleHeartbeat = new Date(Date.now() - 300_000); // 5 min ago
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { state, runner } = createTestRunner(
        {
          bootstrapState: 'running',
          bootstrapHeartbeatAt: staleHeartbeat,
          bootstrapCursor: null,
        },
        pages,
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state.bootstrapState).toBe('done');
    });

    it('skips when running state has fresh heartbeat', async () => {
      const freshHeartbeat = new Date(); // just now
      const { state, mockVaultInstruction, runner } = createTestRunner({
        bootstrapState: 'running',
        bootstrapHeartbeatAt: freshHeartbeat,
        bootstrapCursor: null,
      });

      await runner.bootstrap({ triggerSource: 'env-true' });

      // Should skip — no instructions emitted, state unchanged
      expect(mockVaultInstruction.create).not.toHaveBeenCalled();
      expect(state.bootstrapState).toBe('running');
    });
  });

  describe('bootstrap preparation failures', () => {
    it.each(['env-true', 'admin-force-wipe'] as const)(
      'records a failed bootstrap-started activity during %s',
      async (triggerSource) => {
        const { state, mockPage, mockCreateActivity, runner } =
          createTestRunner();
        const error = new Error('Bootstrap start activity could not be saved');
        mockCreateActivity.mockImplementation(async ({ action }) => {
          if (action === 'vault.resilience.bootstrap-started') throw error;
        });
        const onRunning = vi.fn();

        const rejection = await runner
          .bootstrap({ triggerSource, onRunning })
          .then(() => undefined, (cause: unknown) => cause);

        expect(state.bootstrapState).toBe('failed');
        expect(state.bootstrapLastError).toBe(error.message);
        expect(onRunning).toHaveBeenCalledOnce();
        expect(rejection).toBeUndefined();
        expect(mockPage.estimatedDocumentCount).not.toHaveBeenCalled();
        expect(mockCreateActivity).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'vault.resilience.bootstrap-failed',
            data: { error: error.message },
          }),
        );
      },
    );

    it.each([
      { triggerSource: 'env-force', write: 'reset-all' },
      { triggerSource: 'env-force', write: 'force-warning-active' },
      { triggerSource: 'admin-force-wipe', write: 'reset-all' },
      { triggerSource: 'admin-force-wipe', write: 'force-warning-active' },
    ] as const)(
      'records a failed $write before acknowledging $triggerSource',
      async ({ triggerSource, write }) => {
        const {
          state,
          mockVaultInstruction,
          mockPage,
          mockCreateActivity,
          runner,
        } = createTestRunner();
        const error = new Error(`Failed to save ${write}`);
        if (write === 'reset-all') {
          mockVaultInstruction.create.mockRejectedValueOnce(error);
        } else {
          mockCreateActivity.mockImplementation(async ({ action }) => {
            if (action === 'vault.resilience.force-warning-active') throw error;
          });
        }
        const onRunning = vi.fn();

        const rejection = await runner
          .bootstrap({ triggerSource, onRunning })
          .then(() => undefined, (cause: unknown) => cause);

        expect(state.bootstrapState).toBe('failed');
        expect(state.bootstrapLastError).toBe(error.message);
        expect(rejection).toBe(error);
        expect(onRunning).not.toHaveBeenCalled();
        expect(mockPage.estimatedDocumentCount).not.toHaveBeenCalled();
        expect(mockVaultInstruction.create).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ op: 'reset-all' }),
        );
        expect(mockCreateActivity).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'vault.resilience.bootstrap-failed',
            data: { error: error.message },
          }),
        );
      },
    );


    it.each([
      { triggerSource: 'env-force', read: 'estimatedDocumentCount' },
      { triggerSource: 'admin-force-wipe', read: 'findOne' },
    ] as const)('records a failed $read during $triggerSource', async ({
      triggerSource,
      read,
    }) => {
      const { state, mockPage, mockCreateActivity, runner } =
        createTestRunner();
      const error = new Error('Page metadata temporarily unavailable');
      mockPage[read].mockRejectedValueOnce(error);
      const onRunning = vi.fn();

      await runner.bootstrap({ triggerSource, onRunning });

      expect(onRunning).toHaveBeenCalledOnce();
      expect(state.bootstrapState).toBe('failed');
      expect(state.bootstrapLastError).toBe(error.message);
      expect(mockPage.find).not.toHaveBeenCalled();
      expect(mockCreateActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'vault.resilience.bootstrap-failed',
          data: { error: error.message },
        }),
      );
    });
  });

  // -------------------------------------------------------------------------
  // (f) completeness check fail → failed + bootstrapLastError set
  // -------------------------------------------------------------------------

  describe('(f) completeness check failure → failed state', () => {
    it('sets failed state with error when last instruction not committed', async () => {
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];

      const { state, mockVaultInstruction, runner } = createTestRunner(
        { bootstrapState: 'pending' },
        pages,
      );

      // Override findOne to simulate instruction not committed
      mockVaultInstruction.findOne.mockResolvedValue(null);

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state.bootstrapState).toBe('failed');
      expect(state.bootstrapLastError).toBeTruthy();
      expect(typeof state.bootstrapLastError).toBe('string');
    });

    it('sets failed state when vault-manager processes no instruction within verifyTimeoutMs', async () => {
      // Simulate vault-manager not having processed the last instruction
      // (processedAt remains null). The completeness check should poll until
      // the timeout elapses, then fail.
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { state, mockVaultInstruction, runner } = createTestRunner(
        { bootstrapState: 'pending' },
        pages,
      );

      mockVaultInstruction.findOne.mockImplementation(() =>
        Promise.resolve({ _id: 'instr-id', processedAt: null }),
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state.bootstrapState).toBe('failed');
      expect(state.bootstrapLastError).toContain(
        'vault-manager processed no instruction',
      );
    });

    it('keeps waiting past verifyTimeoutMs while vault-manager keeps processing the instructions before the last', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
      try {
        const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
        const { state, mockVaultInstruction, runner } = createTestRunner(
          { bootstrapState: 'pending' },
          pages,
        );
        // vault-manager works through a long backlog: the oldest waiting
        // instruction changes on every poll, and the last one is processed
        // only after three times the verify timeout (1s in createTestRunner).
        const processedAt = Date.now() + 3_000;
        let oldestWaiting = 0;
        mockVaultInstruction.findOne.mockImplementation(
          (query: { _id?: unknown }) => {
            if (query._id != null) {
              return Promise.resolve({
                _id: query._id,
                processedAt: Date.now() >= processedAt ? new Date() : null,
              });
            }
            oldestWaiting += 1;
            return Promise.resolve({ _id: `backlog-${oldestWaiting}` });
          },
        );

        let settled = false;
        const bootstrapping = runner
          .bootstrap({ triggerSource: 'env-true' })
          .finally(() => {
            settled = true;
          });
        while (!settled) {
          // biome-ignore lint/performance/noAwaitInLoops: advances the fake clock one poll at a time
          await vi.advanceTimersByTimeAsync(500);
        }
        await bootstrapping;

        expect(state.bootstrapLastError ?? null).toBeNull();
        expect(state.bootstrapState).toBe('done');
      } finally {
        vi.useRealTimers();
      }
    });

    it('fails without waiting when vault-manager abandoned the last instruction, even while it keeps processing others', async () => {
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { state, mockVaultInstruction, runner } = createTestRunner(
        { bootstrapState: 'pending' },
        pages,
      );
      let oldestWaiting = 0;
      mockVaultInstruction.findOne.mockImplementation(
        (query: { _id?: unknown }) => {
          if (query._id != null) {
            return Promise.resolve({
              _id: query._id,
              processedAt: null,
              abandonedAt: new Date(),
            });
          }
          oldestWaiting += 1;
          return Promise.resolve({ _id: `later-${oldestWaiting}` });
        },
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state.bootstrapState).toBe('failed');
      expect(state.bootstrapLastError).toContain(
        'vault-manager abandoned the last instruction',
      );
    });

    it('waits for vault-manager processedAt before transitioning to done', async () => {
      // Simulate vault-manager processing on the 3rd poll iteration. Until
      // then findOne returns processedAt=null and bootstrapState should NOT be
      // 'done' yet — only after processedAt is set.
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { state, mockVaultInstruction, runner } = createTestRunner(
        { bootstrapState: 'pending' },
        pages,
      );

      let callCount = 0;
      mockVaultInstruction.findOne.mockImplementation(() => {
        callCount++;
        return Promise.resolve({
          _id: 'instr-id',
          processedAt: callCount >= 3 ? new Date() : null,
        });
      });

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(callCount).toBeGreaterThanOrEqual(3);
      expect(state.bootstrapState).toBe('done');
    });
  });

  describe("(i) deciding each namespace's pages right before writing them", () => {
    const writtenTargets = (create: ReturnType<typeof vi.fn>): string[] =>
      create.mock.calls
        .map(([doc]) => doc)
        .filter((doc) => doc.op === 'bulk-upsert')
        .flatMap((doc) =>
          doc.payload.entries.map(
            (entry: { pageId: string; pagePath: string }) =>
              `${doc.payload.namespace} ${entry.pageId} ${entry.pagePath}`,
          ),
        );

    it('writes at the path and into the namespaces of the grant the gate read, not those read by the stream', async () => {
      const onlyMe: PageGrantState = {
        grant: PageGrant.GRANT_OWNER,
        grantedGroups: [],
        grantedUsers: ['u1'],
      };
      const {
        state,
        mockVaultInstruction,
        mockNamespaceMapper,
        mockRenameGate,
        runner,
      } = createTestRunner({ bootstrapState: 'pending' }, [
        { ...makePageDoc(FAKE_ID_A, '/page-a'), grant: PageGrant.GRANT_PUBLIC },
      ]);
      mockNamespaceMapper.computePageNamespaces.mockImplementation(
        (page: PageGrantState) => ({
          current:
            page.grant === PageGrant.GRANT_OWNER
              ? ['user-u1-only-me']
              : ['public'],
        }),
      );
      mockRenameGate.admitMany.mockResolvedValue(
        new Map<string, Admission>([
          [
            FAKE_ID_A.toString(),
            { kind: 'write', pagePath: '/trash/page-a', grantState: onlyMe },
          ],
        ]),
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(writtenTargets(mockVaultInstruction.create)).toEqual([
        `user-u1-only-me ${FAKE_ID_A.toString()} /trash/page-a`,
      ]);
      // Completed after the instruction written for the moved page was processed.
      const [written] = mockVaultInstruction.create.mock.results;
      const writtenDoc = await written?.value;
      expect(mockVaultInstruction.findOne).toHaveBeenLastCalledWith({
        _id: writtenDoc._id,
      });
      expect(state.bootstrapState).toBe('done');
    });

    it('writes neither held nor gone pages, and still completes', async () => {
      const { state, mockVaultInstruction, mockRenameGate, runner } =
        createTestRunner({ bootstrapState: 'pending' }, [
          makePageDoc(FAKE_ID_A, '/a/held'),
          makePageDoc(FAKE_ID_B, '/gone'),
        ]);
      mockRenameGate.admitMany.mockResolvedValue(
        new Map<string, Admission>([
          [
            FAKE_ID_A.toString(),
            {
              kind: 'held',
              pagePath: '/a/held',
              grantState: publicGrant,
              renames: [{ fromPath: '/a', toPath: '/b' }],
            },
          ],
          [FAKE_ID_B.toString(), { kind: 'gone' }],
        ]),
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(writtenTargets(mockVaultInstruction.create)).toEqual([]);
      expect(state.bootstrapState).toBe('done');
    });

    it('fails the bootstrap, writing no page, when the gate fails', async () => {
      const { state, mockVaultInstruction, mockRenameGate, runner } =
        createTestRunner({ bootstrapState: 'pending' }, [
          makePageDoc(FAKE_ID_A, '/page-a'),
        ]);
      mockRenameGate.admitMany.mockRejectedValue(new Error('gate down'));

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(writtenTargets(mockVaultInstruction.create)).toEqual([]);
      expect(state.bootstrapState).toBe('failed');
      expect(state.bootstrapLastError).toBe('gate down');
    });
  });

  // -------------------------------------------------------------------------
  // onRunning callback — synchronous handshake for HTTP 202 responsiveness
  // -------------------------------------------------------------------------

  describe('one run at a time', () => {
    it('refuses to start a second run while one is in progress, and leaves the first one running', async () => {
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { state, mockPage, runner } = createTestRunner(
        { bootstrapState: 'pending' },
        pages,
      );
      // Reading the pages never finishes, so the first run stays in progress.
      mockPage.find.mockReturnValue({
        cursor: () => ({
          [Symbol.asyncIterator]: () => ({
            next: () => new Promise<never>(() => {}),
          }),
        }),
      });
      let running!: () => void;
      const firstRunning = new Promise<void>((resolve) => {
        running = resolve;
      });
      void runner.bootstrap({ triggerSource: 'env-true', onRunning: running });
      await firstRunning;

      await expect(
        runner.bootstrap({ triggerSource: 'admin-force-wipe' }),
      ).rejects.toBeInstanceOf(BootstrapAlreadyRunningError);
      expect(state.bootstrapState).toBe('running');
      expect(state.bootstrapLastTriggerSource).toBe('env-true');
      await runner.stop();
    });
  });

  describe('onRunning callback', () => {
    it('fires after state has been committed to running', async () => {
      // The callback contract: when onRunning fires, the persisted
      // bootstrapState must already be 'running'. Routes that await this
      // signal to return 202 rely on this ordering — otherwise SWR
      // revalidate after 202 could fetch the pre-transition state.
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { state, runner } = createTestRunner(
        { bootstrapState: 'pending' },
        pages,
      );

      let stateAtCallback: string | null = null;
      const onRunning = vi.fn(() => {
        stateAtCallback = state.bootstrapState;
      });

      await runner.bootstrap({ triggerSource: 'env-true', onRunning });

      expect(onRunning).toHaveBeenCalledTimes(1);
      expect(stateAtCallback).toBe('running');
    });

    it('fires after reset-all instruction has been written (forceWipe path)', async () => {
      // For the destructive wipe path the callback must fire after both
      // state='running' AND the reset-all instruction have been durably
      // committed — otherwise a route returning 202 could acknowledge a
      // wipe that vault-manager has not yet been told about.
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { mockVaultInstruction, runner } = createTestRunner(
        { bootstrapState: 'done' },
        pages,
      );

      let resetAllInsertCountAtCallback = -1;
      const onRunning = vi.fn(() => {
        resetAllInsertCountAtCallback =
          mockVaultInstruction.create.mock.calls.filter(
            (c) => c[0]?.op === 'reset-all',
          ).length;
      });

      await runner.bootstrap({ triggerSource: 'env-force', onRunning });

      expect(onRunning).toHaveBeenCalledTimes(1);
      expect(resetAllInsertCountAtCallback).toBe(1);
    });

    it('is omitted gracefully when no callback is provided', async () => {
      // Pre-existing callers must keep working — onRunning is optional.
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { state, runner } = createTestRunner(
        { bootstrapState: 'pending' },
        pages,
      );

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state.bootstrapState).toBe('done');
    });
  });

  // -------------------------------------------------------------------------
  // (g) max retry → escalated, then abortAutoRetry restores to failed
  // -------------------------------------------------------------------------

  describe('(g) max retry → escalated, abortAutoRetry restores to failed', () => {
    it('transitions to escalated when retry budget exhausted', async () => {
      // retryConfig.maxAttempts = 3; retryAttempts = 3 → budget exhausted
      const { state, runner } = createTestRunner({
        bootstrapState: 'failed',
        bootstrapRetryAttempts: 3,
        bootstrapRetryAborted: false,
      });

      await runner.bootstrap({ triggerSource: 'env-true' });

      expect(state.bootstrapState).toBe('escalated');
    });

    it('abortAutoRetry sets aborted flag and retry fields', async () => {
      const { state, runner } = createTestRunner({
        bootstrapState: 'escalated',
        bootstrapRetryAttempts: 3,
        bootstrapRetryNextAt: new Date(Date.now() + 60_000),
        bootstrapRetryAborted: false,
      });

      await runner.abortAutoRetry();

      expect(state.bootstrapRetryAborted).toBe(true);
      expect(state.bootstrapRetryNextAt).toBeNull();
    });

    it('abortAutoRetry downgrades escalated to failed', async () => {
      const { state, runner } = createTestRunner({
        bootstrapState: 'escalated',
        bootstrapRetryAttempts: 3,
        bootstrapRetryAborted: false,
      });

      await runner.abortAutoRetry();

      expect(state.bootstrapState).toBe('failed');
    });

    it('abortAutoRetry resets retry attempt count to 0', async () => {
      const { state, runner } = createTestRunner({
        bootstrapState: 'escalated',
        bootstrapRetryAttempts: 5,
        bootstrapRetryAborted: false,
      });

      await runner.abortAutoRetry();

      expect(state.bootstrapRetryAttempts).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // (h) abort: aborted flag persists while in-flight bootstrap completes
  // -------------------------------------------------------------------------

  describe('(h) abort flag is respected after bootstrap completes naturally', () => {
    it('aborted=true prevents future retry trigger', async () => {
      const { state, runner } = createTestRunner({
        bootstrapState: 'failed',
        bootstrapRetryAttempts: 2,
        bootstrapRetryAborted: true,
      });

      // Even though state is 'failed' with retries allowed, aborted=true means skip
      await runner.bootstrap({ triggerSource: 'env-true' });

      // Should not have bootstrapped (skip action)
      expect(state.bootstrapState).toBe('failed');
    });
  });

  // -------------------------------------------------------------------------
  // getStatus — comprehensive check
  // -------------------------------------------------------------------------

  describe('getStatus()', () => {
    it('returns null fields when no doc exists', async () => {
      const { mockVaultSyncState, runner } = createTestRunner();

      mockVaultSyncState.findOne.mockReturnValue({
        lean: () => Promise.resolve(null),
      });

      const status = await runner.getStatus();

      expect(status.bootstrap.state).toBe('pending');
      expect(status.bootstrap.cursor).toBeNull();
      expect(status.retry).toBeNull();
      expect(status.drift).toBeNull();
      expect(status.lastTriggerSource).toBeNull();
      expect(status.forceWarningActive).toBe(false);
    });

    it('populates RetryStatus when retry fields are set', async () => {
      const nextAt = new Date(Date.now() + 30_000);
      const { runner } = createTestRunner({
        bootstrapState: 'retrying',
        bootstrapRetryAttempts: 2,
        bootstrapRetryNextAt: nextAt,
        bootstrapRetryAborted: false,
        bootstrapLastError: 'timeout',
      });

      const status = await runner.getStatus();

      expect(status.retry).not.toBeNull();
      expect(status.retry!.attemptNo).toBe(2);
      expect(status.retry!.nextAttemptAt).toEqual(nextAt);
      expect(status.retry!.lastError).toBe('timeout');
      expect(status.retry!.aborted).toBe(false);
    });

    it('populates DriftStatus when drift fields are set', async () => {
      const sweepAt = new Date('2025-06-01');
      const { runner } = createTestRunner({
        driftLastSweepAt: sweepAt,
        driftDetectedSinceBoot: 3,
        driftRepairsEmittedSinceBoot: 2,
        driftLastError: null,
      });

      const status = await runner.getStatus();

      expect(status.drift).not.toBeNull();
      expect(status.drift!.lastSweepAt).toEqual(sweepAt);
      expect(status.drift!.detectedSinceBoot).toBe(3);
      expect(status.drift!.repairsEmittedSinceBoot).toBe(2);
    });

    it('forceWarningActive is true when lastTriggerSource is env-force AND env is still force', async () => {
      const { runner } = createTestRunner(
        {
          bootstrapLastTriggerSource: 'env-force',
          bootstrapState: 'done',
        },
        [],
        { bootstrapOnStartEnv: 'force' },
      );

      const status = await runner.getStatus();

      expect(status.forceWarningActive).toBe(true);
    });

    it('forceWarningActive is false when lastTriggerSource is env-force but env was changed to true', async () => {
      // Past bootstrap was env-force; admin then changed env to 'true' and restarted.
      // The warning must NOT fire — its message is about the *current* env still being 'force'.
      const { runner } = createTestRunner(
        {
          bootstrapLastTriggerSource: 'env-force',
          bootstrapState: 'done',
        },
        [],
        { bootstrapOnStartEnv: 'true' },
      );

      const status = await runner.getStatus();

      expect(status.forceWarningActive).toBe(false);
    });

    it('forceWarningActive is false when lastTriggerSource is env-force but env was changed to false', async () => {
      const { runner } = createTestRunner(
        {
          bootstrapLastTriggerSource: 'env-force',
          bootstrapState: 'done',
        },
        [],
        { bootstrapOnStartEnv: 'false' },
      );

      const status = await runner.getStatus();

      expect(status.forceWarningActive).toBe(false);
    });

    it('forceWarningActive is false when env is force but the last bootstrap was NOT env-force', async () => {
      // E.g. admin-wipe-driven bootstrap, while env is still force. The doc
      // records 'admin-force-wipe' as the trigger source. No warning because
      // the *last* bootstrap was not env-driven — the next restart would,
      // however, trigger env-force; that is the watcher's concern, not this
      // banner's. Banner only fires when both sides agree.
      const { runner } = createTestRunner(
        {
          bootstrapLastTriggerSource: 'admin-force-wipe',
          bootstrapState: 'done',
        },
        [],
        { bootstrapOnStartEnv: 'force' },
      );

      const status = await runner.getStatus();

      expect(status.forceWarningActive).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // getStatus — runner liveness
  //
  // Contract: isStaleRunner answers "the state says a bootstrap is in flight,
  // but is anyone still working on it?". Callers (the admin UI) use it to
  // decide whether a re-bootstrap may be started, so it must be false while a
  // real run is progressing and true once the owning process has gone away.
  // The staleness threshold belongs to the server (heartbeatStaleMs = 120s in
  // this fixture); callers must not have to re-derive it.
  // -------------------------------------------------------------------------

  describe('getStatus() — runner liveness (isStaleRunner)', () => {
    it('is false while a running bootstrap keeps its heartbeat within the threshold', async () => {
      const { runner } = createTestRunner({
        bootstrapState: 'running',
        bootstrapHeartbeatAt: new Date(Date.now() - 119_000),
      });

      const status = await runner.getStatus();

      expect(status.bootstrap.isStaleRunner).toBe(false);
    });

    it('is true once a running bootstrap heartbeat is older than the threshold', async () => {
      const { runner } = createTestRunner({
        bootstrapState: 'running',
        bootstrapHeartbeatAt: new Date(Date.now() - 121_000),
      });

      const status = await runner.getStatus();

      expect(status.bootstrap.isStaleRunner).toBe(true);
    });

    it('is true for a verifying bootstrap whose heartbeat has expired', async () => {
      // The heartbeat keeps ticking through the completeness check, so an
      // expired heartbeat in 'verifying' means the owning process is gone.
      const { runner } = createTestRunner({
        bootstrapState: 'verifying',
        bootstrapHeartbeatAt: new Date(Date.now() - 600_000),
      });

      const status = await runner.getStatus();

      expect(status.bootstrap.isStaleRunner).toBe(true);
    });

    it('is true for a running bootstrap that never wrote a heartbeat', async () => {
      const { runner } = createTestRunner({
        bootstrapState: 'running',
        bootstrapHeartbeatAt: null,
      });

      const status = await runner.getStatus();

      expect(status.bootstrap.isStaleRunner).toBe(true);
    });

    it.each([
      'done',
      'failed',
      'escalated',
      'pending',
    ] as const)('is false for the settled state %s even when the heartbeat is ancient', async (settledState) => {
      const { runner } = createTestRunner({
        bootstrapState: settledState,
        bootstrapHeartbeatAt: new Date(Date.now() - 86_400_000),
      });

      const status = await runner.getStatus();

      expect(status.bootstrap.isStaleRunner).toBe(false);
    });

    it('exposes the raw heartbeat timestamp so operators can see how old it is', async () => {
      const heartbeatAt = new Date('2026-06-16T13:10:30.008Z');
      const { runner } = createTestRunner({
        bootstrapState: 'running',
        bootstrapHeartbeatAt: heartbeatAt,
      });

      const status = await runner.getStatus();

      expect(status.bootstrap.heartbeatAt).toEqual(heartbeatAt);
    });

    it('is false when no state document exists yet', async () => {
      const { mockVaultSyncState, runner } = createTestRunner();
      mockVaultSyncState.findOne.mockReturnValue({
        lean: () => Promise.resolve(null),
      });

      const status = await runner.getStatus();

      expect(status.bootstrap.isStaleRunner).toBe(false);
      expect(status.bootstrap.heartbeatAt).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // stop()
  // -------------------------------------------------------------------------

  describe('stop()', () => {
    it('resolves without throwing', async () => {
      const { runner } = createTestRunner();
      await expect(runner.stop()).resolves.toBeUndefined();
    });
  });

  // -------------------------------------------------------------------------
  // initOnStartup()
  // -------------------------------------------------------------------------

  describe('initOnStartup()', () => {
    it('triggers bootstrap when state is pending', async () => {
      const pages = [makePageDoc(FAKE_ID_A, '/page-a')];
      const { state, runner } = createTestRunner(
        { bootstrapState: 'pending' },
        pages,
      );

      await runner.initOnStartup();

      expect(state.bootstrapState).toBe('done');
    });

    it('does not bootstrap when state is done', async () => {
      const { state, mockVaultInstruction, runner } = createTestRunner({
        bootstrapState: 'done',
      });

      await runner.initOnStartup();

      expect(mockVaultInstruction.create).not.toHaveBeenCalled();
      expect(state.bootstrapState).toBe('done');
    });
  });
});
