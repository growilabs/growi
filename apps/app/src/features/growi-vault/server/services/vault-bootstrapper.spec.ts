import { afterEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks — the facade wires the real models; stand them in without MongoDB.
// ---------------------------------------------------------------------------

vi.mock('~/features/growi-vault/server/models/vault-instruction', () => ({
  VaultInstruction: { create: vi.fn(), findPendingRunIds: vi.fn() },
}));

vi.mock('~/features/growi-vault/server/models/vault-sync-state', () => ({
  VaultSyncState: {
    findOneAndUpdate: vi.fn(),
    updateOne: vi.fn(),
    findOne: vi.fn(),
  },
}));

vi.mock('~/features/growi-vault/server/models/vault-reconcile-run', () => ({
  VaultReconcileRun: { findByRunId: vi.fn() },
}));

vi.mock('~/utils/logger', () => ({
  default: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('~/server/service/config-manager', () => ({
  configManager: {
    getConfig: vi.fn((key: string) => {
      const config: Record<string, number | string> = {
        'app:vaultBootstrapRetryMax': 5,
        'app:vaultBootstrapRetryBaseMs': 30_000,
        'app:vaultBootstrapRetryMaxMs': 1_800_000,
        'app:vaultBootstrapHeartbeatIntervalMs': 15_000,
        'app:vaultBootstrapHeartbeatStaleMs': 120_000,
        'app:vaultDriftDetectionIntervalMs': 300_000,
        'app:vaultDriftMaxPagesPerTick': 10_000,
      };
      return config[key] ?? 0;
    }),
  },
}));

import { VaultInstruction } from '~/features/growi-vault/server/models/vault-instruction';
import { VaultReconcileRun } from '~/features/growi-vault/server/models/vault-reconcile-run';
import { VaultSyncState } from '~/features/growi-vault/server/models/vault-sync-state';

import { createVaultBootstrapper } from './vault-bootstrapper';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Makes VaultSyncState.findOne().lean() resolve the given document. */
const storedSyncState = (doc: Record<string, unknown> | null): void => {
  vi.mocked(VaultSyncState.findOne).mockReturnValue({
    lean: vi.fn().mockResolvedValue(doc),
  } as never);
};

describe('VaultBootstrapper', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('wipeAndRebootstrap', () => {
    it('writes one rebuild instruction, signals running, and settles once the run is done', async () => {
      storedSyncState({
        _id: 'singleton',
        bootstrapState: 'done',
        bootstrapRetryAttempts: 0,
        bootstrapRetryAborted: false,
      });
      vi.mocked(VaultSyncState.updateOne).mockResolvedValue({
        matchedCount: 1,
      } as never);
      vi.mocked(VaultInstruction.create).mockResolvedValue({} as never);
      vi.mocked(VaultReconcileRun.findByRunId).mockImplementation(
        async (runId) => ({
          runId,
          scope: { kind: 'all' },
          isRebuild: true,
          placedPageCount: 2,
          startedAt: new Date(),
          status: 'done',
          completedAt: new Date(),
        }),
      );
      const onRunning = vi.fn();

      const bootstrapper = createVaultBootstrapper();
      await bootstrapper.wipeAndRebootstrap({
        triggerSource: 'admin-force-wipe',
        onRunning,
      });
      await bootstrapper.stop();

      expect(onRunning).toHaveBeenCalledOnce();
      const written = vi
        .mocked(VaultInstruction.create)
        .mock.calls.map(([doc]) => doc);
      expect(written).toEqual([
        expect.objectContaining({
          op: 'rebuild',
          payload: { runId: expect.any(String) },
        }),
      ]);
      expect(VaultSyncState.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ bootstrapState: 'verifying' }),
        expect.objectContaining({
          $set: expect.objectContaining({ bootstrapState: 'done' }),
        }),
      );
    });
  });

  describe('getStatus', () => {
    it('returns pending status with zero values when no sync state document exists', async () => {
      storedSyncState(null);

      const status = await createVaultBootstrapper().getStatus();

      expect(status).toEqual({
        state: 'pending',
        processed: 0,
        totalEstimated: null,
        startedAt: null,
        completedAt: null,
        lastError: null,
        heartbeatAt: null,
        isStaleRunner: false,
      });
    });

    it('returns the bootstrap fields of the stored sync state', async () => {
      const startedAt = new Date('2024-01-01T00:00:00Z');
      const heartbeatAt = new Date();
      storedSyncState({
        _id: 'singleton',
        bootstrapState: 'verifying',
        bootstrapRunId: 'run-1',
        bootstrapProcessed: 42,
        bootstrapTotalEstimated: null,
        bootstrapStartedAt: startedAt,
        bootstrapCompletedAt: null,
        bootstrapLastError: null,
        bootstrapHeartbeatAt: heartbeatAt,
        bootstrapRetryAttempts: 0,
        bootstrapRetryAborted: false,
        driftDetectedSinceBoot: 0,
      });

      const status = await createVaultBootstrapper().getStatus();

      expect(status).toEqual({
        state: 'verifying',
        processed: 42,
        totalEstimated: null,
        startedAt,
        completedAt: null,
        lastError: null,
        heartbeatAt,
        isStaleRunner: false,
      });
    });
  });
});
