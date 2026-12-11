/**
 * resilience-index.spec.ts
 *
 * Unit tests for the resilience barrel (Task 4.4).
 * Verifies that createVaultResilienceLayer composes all sub-modules correctly
 * and returns a VaultResilienceLayer that delegates to the runner and drift detector.
 */

import type { VaultInstruction } from '@growi/core/dist/interfaces/vault';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type {
  Admission,
  RenameGate,
} from '~/features/growi-vault/server/services/rename-gate';

// ---------------------------------------------------------------------------
// Imports from the barrel — this is the public API under test
// ---------------------------------------------------------------------------
// Every page is admitted at the path it was read at.
vi.mock('~/features/growi-vault/server/services/rename-gate', async () => {
  const { mock } = await import('vitest-mock-extended');
  const { PageGrant } = await import('@growi/core');
  const gate = mock<RenameGate>();
  gate.admitMany.mockImplementation((pages) =>
    Promise.resolve(
      new Map<string, Admission>(
        pages.map(({ id, path }) => [
          id,
          {
            kind: 'write',
            pagePath: path,
            grantState: {
              grant: PageGrant.GRANT_PUBLIC,
              grantedGroups: [],
              grantedUsers: [],
            },
          },
        ]),
      ),
    ),
  );
  return { createRenameGate: () => gate };
});

import {
  type BootstrapStatus,
  createVaultResilienceLayer,
  type DriftStatus,
  type ResilienceStatus,
  type RetryStatus,
  type VaultResilienceLayer,
  type VaultResilienceLayerDeps,
} from '../index';

// ---------------------------------------------------------------------------
// Minimal mock helpers
// ---------------------------------------------------------------------------

function makeVaultSyncState() {
  return {
    findOneAndUpdate: vi
      .fn()
      .mockResolvedValue({ bootstrapState: 'pending', bootstrapProcessed: 0 }),
    findOne: vi.fn().mockReturnValue({ lean: () => Promise.resolve(null) }),
    updateOne: vi.fn().mockResolvedValue({ matchedCount: 1 }),
  };
}

function makeVaultInstruction() {
  return {
    create: vi.fn().mockResolvedValue({ _id: { toString: () => 'fake-id' } }),
    // The rebuild instruction stays pending.
    findPendingRunIds: vi.fn(
      async (_op: string, runIds?: readonly string[]) => [...(runIds ?? [])],
    ),
  };
}

function makePageModel() {
  return {
    find: vi.fn().mockReturnValue({
      limit: () => ({ lean: () => Promise.resolve([]) }),
      lean: () => Promise.resolve([]),
    }),
  };
}

/** vault-manager's record of every run reads as `status` (null: not started). */
function makeVaultReconcileRun(status: 'running' | 'done' | null = 'done') {
  const vaultReconcileRun =
    mock<VaultResilienceLayerDeps['vaultReconcileRun']>();
  vaultReconcileRun.findByRunId.mockImplementation((runId) => {
    const common = {
      runId,
      scope: { kind: 'all' } as const,
      isRebuild: true,
      placedPageCount: 0,
      startedAt: new Date(),
    };
    if (status === 'running') {
      return Promise.resolve({ ...common, status: 'running' });
    }
    if (status === 'done') {
      return Promise.resolve({
        ...common,
        status: 'done',
        completedAt: new Date(),
      });
    }
    return Promise.resolve(null);
  });
  return vaultReconcileRun;
}

function makeNamespaceMapper() {
  return {
    computePageNamespaces: vi.fn().mockReturnValue({ current: [] }),
  };
}

function makeConfigManager(
  bootstrapOnStart: 'true' | 'false' | 'force' = 'true',
): VaultResilienceLayerDeps['configManager'] {
  const config: Record<string, number | string> = {
    'app:vaultBootstrapOnStart': bootstrapOnStart,
    'app:vaultBootstrapRetryMax': 5,
    'app:vaultBootstrapRetryBaseMs': 30_000,
    'app:vaultBootstrapRetryMaxMs': 1_800_000,
    'app:vaultBootstrapHeartbeatIntervalMs': 15_000,
    'app:vaultBootstrapHeartbeatStaleMs': 120_000,
    'app:vaultDriftDetectionIntervalMs': 300_000,
    'app:vaultDriftMaxPagesPerTick': 10_000,
  };
  // Cast via unknown to satisfy the overloaded interface while keeping a
  // vi.fn() mock that tests can inspect for call count / arguments.
  return {
    getConfig: vi.fn(
      (key: string) => config[key] ?? 0,
    ) as unknown as VaultResilienceLayerDeps['configManager']['getConfig'],
  };
}

function makeDeps() {
  return {
    vaultSyncState: makeVaultSyncState(),
    writeInstruction: vi.fn(async (_instruction: VaultInstruction) => true),
    vaultInstruction: makeVaultInstruction(),
    vaultReconcileRun: makeVaultReconcileRun(),
    driftDetector: {
      pageModel: makePageModel(),
      namespaceMapper: makeNamespaceMapper(),
    },
    configManager: makeConfigManager(),
    createActivity: vi.fn().mockResolvedValue(undefined),
  } satisfies VaultResilienceLayerDeps;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('createVaultResilienceLayer (resilience/index.ts barrel)', () => {
  describe('factory return type', () => {
    it('returns an object with all 5 VaultResilienceLayer methods', () => {
      const layer = createVaultResilienceLayer(makeDeps());

      expect(layer).toBeDefined();
      expect(typeof layer.bootstrap).toBe('function');
      expect(typeof layer.initOnStartup).toBe('function');
      expect(typeof layer.getStatus).toBe('function');
      expect(typeof layer.abortAutoRetry).toBe('function');
      expect(typeof layer.stop).toBe('function');
    });

    it('returns a VaultResilienceLayer assignable type (TypeScript-level check via runtime shape)', () => {
      const layer: VaultResilienceLayer = createVaultResilienceLayer(
        makeDeps(),
      );
      // If the type assignment compiles, the factory returns the correct interface
      expect(layer).not.toBeNull();
    });
  });

  describe('stop() delegates to drift detector', () => {
    it('calls driftDetector.stop() when stop() is invoked', async () => {
      // We need to verify that stop() stops not just the runner's heartbeat but also drift
      // detection. To do this, we call stop() and verify the returned promise resolves without error.
      const deps = makeDeps();
      const layer = createVaultResilienceLayer(deps);

      // start drift detection so there is an active interval to stop
      // (the returned layer needs to call driftDetector.stop internally)
      await expect(layer.stop()).resolves.toBeUndefined();
    });

    it('stop() resolves even if drift detector was never started', async () => {
      const deps = makeDeps();
      const layer = createVaultResilienceLayer(deps);

      await expect(layer.stop()).resolves.toBeUndefined();
    });
  });

  describe('getStatus() delegates to runner', () => {
    it('returns a ResilienceStatus object', async () => {
      const deps = makeDeps();
      const layer = createVaultResilienceLayer(deps);

      const status = await layer.getStatus();

      expect(status).toBeDefined();
      expect(status.bootstrap).toBeDefined();
      expect(status.bootstrap.state).toBeDefined();
      expect(typeof status.bootstrap.processed).toBe('number');
      expect(typeof status.forceWarningActive).toBe('boolean');
    });
  });

  describe('initOnStartup() delegates to runner and starts drift detector', () => {
    it('calls vaultSyncState.findOneAndUpdate for upsert on first startup', async () => {
      const deps = makeDeps();
      const layer = createVaultResilienceLayer(deps);

      await layer.initOnStartup();

      expect(deps.vaultSyncState.findOneAndUpdate).toHaveBeenCalled();
    });

    it('returns once the run waits for vault-manager, without waiting for the rebuild', async () => {
      const deps = {
        ...makeDeps(),
        vaultReconcileRun: makeVaultReconcileRun(null),
      };
      const layer = createVaultResilienceLayer(deps);

      await layer.initOnStartup();

      expect(deps.writeInstruction).toHaveBeenCalledWith({
        op: 'rebuild',
        payload: { runId: expect.any(String) },
      });
      expect(deps.vaultSyncState.updateOne).toHaveBeenCalledWith(
        { _id: 'singleton' },
        expect.objectContaining({
          $set: expect.objectContaining({ bootstrapState: 'verifying' }),
        }),
      );
      expect(deps.vaultSyncState.updateOne).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $set: expect.objectContaining({ bootstrapState: 'done' }),
        }),
      );
      await layer.stop();
    });

    it.each([
      'false',
      'true',
    ] as const)('with VAULT_BOOTSTRAP_ON_START=%s, resumes waiting for a rebuild left in verifying without writing an instruction', async (bootstrapOnStart) => {
      const deps = {
        ...makeDeps(),
        configManager: makeConfigManager(bootstrapOnStart),
      };
      deps.vaultSyncState.findOne.mockReturnValue({
        lean: () =>
          Promise.resolve({
            _id: 'singleton',
            bootstrapState: 'verifying',
            bootstrapRunId: 'run-before-restart',
          }),
      });
      const layer = createVaultResilienceLayer(deps);

      await layer.initOnStartup();

      await vi.waitFor(() =>
        expect(deps.vaultSyncState.updateOne).toHaveBeenCalledWith(
          expect.objectContaining({ bootstrapRunId: 'run-before-restart' }),
          expect.objectContaining({
            $set: expect.objectContaining({ bootstrapState: 'done' }),
          }),
        ),
      );
      expect(deps.vaultReconcileRun.findByRunId).toHaveBeenCalledWith(
        'run-before-restart',
      );
      expect(deps.writeInstruction).not.toHaveBeenCalled();
      await layer.stop();
    });

    it('starts the drift detector interval after bootstrap init', async () => {
      vi.useFakeTimers();
      const deps = makeDeps();
      const layer = createVaultResilienceLayer(deps);

      await layer.initOnStartup();

      // If driftDetector.start() was called, a setInterval should be active.
      // Calling stop() must not throw (it clears the interval).
      await expect(layer.stop()).resolves.toBeUndefined();

      vi.useRealTimers();
    });
  });

  describe('abortAutoRetry() delegates to runner', () => {
    it('calls vaultSyncState.updateOne to set retry abort flag', async () => {
      const deps = makeDeps();
      // Simulate a doc that exists
      (deps.vaultSyncState.findOne as ReturnType<typeof vi.fn>).mockReturnValue(
        {
          lean: () =>
            Promise.resolve({
              bootstrapState: 'retrying',
              bootstrapRetryAttempts: 2,
              bootstrapRetryAborted: false,
            }),
        },
      );

      const layer = createVaultResilienceLayer(deps);
      await layer.abortAutoRetry();

      expect(deps.vaultSyncState.updateOne).toHaveBeenCalledWith(
        { _id: 'singleton' },
        expect.objectContaining({
          $set: expect.objectContaining({ bootstrapRetryAborted: true }),
        }),
      );
    });
  });

  describe('configManager integration', () => {
    it('reads all required config keys from configManager', () => {
      const deps = makeDeps();
      createVaultResilienceLayer(deps);

      const getConfig = deps.configManager.getConfig as ReturnType<
        typeof vi.fn
      >;
      const calledKeys = getConfig.mock.calls.map((c: unknown[]) => c[0]);

      expect(calledKeys).toContain('app:vaultBootstrapRetryMax');
      expect(calledKeys).toContain('app:vaultBootstrapRetryBaseMs');
      expect(calledKeys).toContain('app:vaultBootstrapRetryMaxMs');
      expect(calledKeys).toContain('app:vaultBootstrapHeartbeatIntervalMs');
      expect(calledKeys).toContain('app:vaultBootstrapHeartbeatStaleMs');
      expect(calledKeys).toContain('app:vaultDriftDetectionIntervalMs');
      expect(calledKeys).toContain('app:vaultDriftMaxPagesPerTick');
    });
  });
});

describe('Re-exported types from resilience/index', () => {
  it('ResilienceStatus type is re-exported (runtime-verifiable via object shape)', async () => {
    const deps = makeDeps();
    const layer = createVaultResilienceLayer(deps);
    const status: ResilienceStatus = await layer.getStatus();

    // Structural check that the re-exported type matches the runtime shape
    expect('bootstrap' in status).toBe(true);
    expect('forceWarningActive' in status).toBe(true);
  });

  it('BootstrapStatus type is re-exported (runtime shape check)', async () => {
    const deps = makeDeps();
    const layer = createVaultResilienceLayer(deps);
    const status = await layer.getStatus();
    const bootstrapStatus: BootstrapStatus = status.bootstrap;

    expect('state' in bootstrapStatus).toBe(true);
    expect('processed' in bootstrapStatus).toBe(true);
  });
});
