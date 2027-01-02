import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createVaultAdminRouter } from './vault-admin';

// ---------------------------------------------------------------------------
// Module mocks — declared before imports so vi.mock() hoisting applies.
// ---------------------------------------------------------------------------

vi.mock('../services/vault-bootstrapper', async () => ({
  vaultBootstrapperFactory: vi.fn(() => mockBootstrapper),
  BootstrapAlreadyRunningError: (
    await vi.importActual<
      typeof import('../services/resilience/bootstrap-runner')
    >('../services/resilience/bootstrap-runner')
  ).BootstrapAlreadyRunningError,
}));

vi.mock('../services/vault-settings-service', () => ({
  vaultSettingsService: {
    getSettings: vi.fn().mockResolvedValue({
      enabled: true,
      managerEndpoint: 'http://vault-manager:3100',
      managerInternalSecret: 'test-secret',
    }),
  },
}));

vi.mock('~/server/service/config-manager', () => ({
  configManager: {},
}));

vi.mock('~/utils/logger', () => ({
  default: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// Mock admin/login required factories — these require a real Crowi instance and
// MongoDB connection which are unavailable in unit tests. The router under test
// is constructed without a crowi argument so these factories are never called,
// but they must be resolvable at import time.
vi.mock('~/server/middlewares/admin-required', () => ({
  default: vi.fn(
    () => (_req: unknown, _res: unknown, next: () => void) => next(),
  ),
}));

vi.mock('~/server/middlewares/login-required', () => ({
  default: vi.fn(
    () => (_req: unknown, _res: unknown, next: () => void) => next(),
  ),
}));

// ---------------------------------------------------------------------------
// Stub implementations
// ---------------------------------------------------------------------------

const mockBootstrapper = {
  getStatus: vi.fn(),
  start: vi.fn(),
  wipeAndRebootstrap: vi.fn(),
  initOnStartup: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn().mockResolvedValue(undefined),
  getResilienceStatus: vi.fn(),
  abortAutoRetry: vi.fn(),
};

const mockManagerClient = {
  getStorageStats: vi.fn(),
  getHealth: vi.fn(),
  composeView: vi.fn(),
  proxyGitRequest: vi.fn(),
};

// ---------------------------------------------------------------------------
// Import mocked singletons so tests can reconfigure them.
// ---------------------------------------------------------------------------

import type { VaultReconcileRunView } from '@growi/core/dist/interfaces/vault';
import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';

import adminRequiredFactory from '~/server/middlewares/admin-required';
import loginRequiredFactory from '~/server/middlewares/login-required';

import { vaultSettingsService } from '../services/vault-settings-service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FULL_RECONCILE_INTERVAL_MS = 3_600_000;

const mockSyncState = {
  read: vi.fn(),
};

const mockReconcileRuns = {
  findLatestFullRun: vi.fn(),
};

/** Build a minimal Express app with the vault admin router mounted. */
function buildApp(crowi?: unknown, user?: unknown) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { user });
    next();
  });
  app.use(
    '/_api/admin/vault',
    createVaultAdminRouter({
      bootstrapper: mockBootstrapper,
      managerClient: mockManagerClient,
      readSyncState: mockSyncState.read,
      reconcileRuns: mockReconcileRuns,
      fullReconcileIntervalMs: () => FULL_RECONCILE_INTERVAL_MS,
      crowi,
    }),
  );
  return app;
}

const syncStateFixture = (
  over: Partial<{
    contentFormatVersion: number | null;
    applyRetry: {
      op: 'place-pages';
      attempts: number;
      since: Date;
      lastError: string;
    } | null;
  }> = {},
) => ({
  contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
  applyRetry: null,
  ...over,
});

/** A complete BootstrapStatus fixture. */
const doneStatus = {
  state: 'done' as const,
  processed: 1000,
  totalEstimated: 1000,
  startedAt: new Date('2024-01-01T00:00:00Z'),
  completedAt: new Date('2024-01-01T01:00:00Z'),
  lastError: null,
};

/** A StorageStatsResponse fixture. */
const storageStatsFixture = {
  namespaceCount: 5,
  totalCommitCount: 1000,
  repoSizeBytes: 512000,
};

/** A ResilienceStatus fixture covering all fields. */
const resilienceStatusFixture = {
  bootstrap: {
    state: 'done' as const,
    processed: 1000,
    totalEstimated: 1000,
    startedAt: new Date('2024-01-01T00:00:00Z'),
    completedAt: new Date('2024-01-01T01:00:00Z'),
    lastError: null,
  },
  retry: {
    attemptNo: 2,
    nextAttemptAt: null,
    lastError: null,
    aborted: false,
  },
  lastTriggerSource: 'startup' as const,
  forceWarningActive: false,
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('VaultAdminRouter', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // resetAllMocks wipes mockResolvedValue set in the vi.mock factory, so
    // re-arm the vault settings stub with a sensible default for each test.
    vi.mocked(vaultSettingsService.getSettings).mockResolvedValue({
      enabled: true,
      managerEndpoint: 'http://vault-manager:3100',
      managerInternalSecret: 'test-secret',
    });
    mockSyncState.read.mockResolvedValue(syncStateFixture());
    mockReconcileRuns.findLatestFullRun.mockResolvedValue(null);
    mockManagerClient.getHealth.mockResolvedValue({
      status: 'ok',
      formatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      formatState: 'ready',
      applyRetry: null,
    });
  });

  // -------------------------------------------------------------------------
  // GET /status
  // -------------------------------------------------------------------------

  describe('GET /status', () => {
    it('returns bootstrap status and storage stats when both succeed', async () => {
      mockBootstrapper.getStatus.mockResolvedValue(doneStatus);
      mockManagerClient.getStorageStats.mockResolvedValue(storageStatsFixture);

      const app = buildApp();
      const res = await request(app).get('/_api/admin/vault/status');

      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.data.bootstrapState).toBe('done');
      expect(res.body.data.processed).toBe(1000);
      expect(res.body.data.totalEstimated).toBe(1000);
      expect(res.body.data.storageStats).toMatchObject({
        namespaceCount: 5,
        totalCommitCount: 1000,
      });
    });

    it('returns storageStats as null when vault-manager call fails', async () => {
      mockBootstrapper.getStatus.mockResolvedValue(doneStatus);
      mockManagerClient.getStorageStats.mockRejectedValue(
        new Error('vault-manager unreachable'),
      );

      const app = buildApp();
      const res = await request(app).get('/_api/admin/vault/status');

      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      // Bootstrap info is still present.
      expect(res.body.data.bootstrapState).toBe('done');
      // Storage stats gracefully degrade to null.
      expect(res.body.data.storageStats).toBeNull();
    });

    it('returns 500 when getStatus itself throws', async () => {
      mockBootstrapper.getStatus.mockRejectedValue(
        new Error('DB connection error'),
      );

      const app = buildApp();
      const res = await request(app).get('/_api/admin/vault/status');

      expect(res.status).toBe(500);
      expect(res.body.ok).toBe(false);
    });

    // The admin UI decides whether a re-bootstrap may be started from this
    // response, so the runner-liveness verdict has to travel with the state.
    // The staleness threshold is server-side config — the UI must not have to
    // re-derive it from a timestamp.
    it('reports isStaleRunner=true when the in-flight run has no live runner', async () => {
      mockBootstrapper.getStatus.mockResolvedValue({
        ...doneStatus,
        state: 'running',
        completedAt: null,
        heartbeatAt: new Date('2026-01-01T00:00:00Z'),
        isStaleRunner: true,
      });
      mockManagerClient.getStorageStats.mockResolvedValue(storageStatsFixture);

      const app = buildApp();
      const res = await request(app).get('/_api/admin/vault/status');

      expect(res.status).toBe(200);
      expect(res.body.data.bootstrapState).toBe('running');
      expect(res.body.data.isStaleRunner).toBe(true);
      expect(res.body.data.heartbeatAt).toBe('2026-01-01T00:00:00.000Z');
    });

    describe('readiness and format version', () => {
      it('reports ready when the content format is current and bootstrap is done', async () => {
        mockBootstrapper.getStatus.mockResolvedValue(doneStatus);
        mockManagerClient.getStorageStats.mockResolvedValue(
          storageStatsFixture,
        );

        const res = await request(buildApp()).get('/_api/admin/vault/status');

        expect(res.body.data.readiness).toEqual({ kind: 'ready' });
        expect(res.body.data.managerFormatVersion).toBe(
          VAULT_PLACEMENT_FORMAT_VERSION,
        );
        expect(res.body.data.versionMismatch).toBe(false);
        expect(res.body.data.applyRetry).toBeNull();
      });

      it('reports rebuild-required when the stored content format is not the current one', async () => {
        mockBootstrapper.getStatus.mockResolvedValue(doneStatus);
        mockManagerClient.getStorageStats.mockResolvedValue(
          storageStatsFixture,
        );
        mockSyncState.read.mockResolvedValue(
          syncStateFixture({ contentFormatVersion: null }),
        );

        const res = await request(buildApp()).get('/_api/admin/vault/status');

        expect(res.body.data.readiness).toEqual({ kind: 'rebuild-required' });
      });

      it('reports a version mismatch when vault-manager runs another format version', async () => {
        mockBootstrapper.getStatus.mockResolvedValue(doneStatus);
        mockManagerClient.getStorageStats.mockResolvedValue(
          storageStatsFixture,
        );
        mockManagerClient.getHealth.mockResolvedValue({
          status: 'ok',
          formatVersion: VAULT_PLACEMENT_FORMAT_VERSION + 1,
          formatState: 'rebuild-required',
          applyRetry: null,
        });

        const res = await request(buildApp()).get('/_api/admin/vault/status');

        expect(res.status).toBe(200);
        expect(res.body.data.managerFormatVersion).toBe(
          VAULT_PLACEMENT_FORMAT_VERSION + 1,
        );
        expect(res.body.data.versionMismatch).toBe(true);
      });

      it('still answers, with a null format version and no mismatch, when /health fails', async () => {
        mockBootstrapper.getStatus.mockResolvedValue(doneStatus);
        mockManagerClient.getStorageStats.mockResolvedValue(
          storageStatsFixture,
        );
        mockManagerClient.getHealth.mockRejectedValue(
          new Error('vault-manager unreachable'),
        );

        const res = await request(buildApp()).get('/_api/admin/vault/status');

        expect(res.status).toBe(200);
        expect(res.body.data.managerFormatVersion).toBeNull();
        expect(res.body.data.versionMismatch).toBe(false);
        expect(res.body.data.bootstrapState).toBe('done');
      });

      it('treats a 200 /health body without formatVersion as an older vault-manager (mismatch)', async () => {
        mockBootstrapper.getStatus.mockResolvedValue(doneStatus);
        mockManagerClient.getStorageStats.mockResolvedValue(
          storageStatsFixture,
        );
        mockManagerClient.getHealth.mockResolvedValue({ status: 'ok' });

        const res = await request(buildApp()).get('/_api/admin/vault/status');

        expect(res.body.data.managerFormatVersion).toBeNull();
        expect(res.body.data.versionMismatch).toBe(true);
      });

      it('asks /health and storage stats at the same time', async () => {
        mockBootstrapper.getStatus.mockResolvedValue(doneStatus);
        let releaseHealth: () => void = () => {};
        mockManagerClient.getHealth.mockReturnValue(
          new Promise((resolve) => {
            releaseHealth = () =>
              resolve({
                status: 'ok',
                formatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
              });
          }),
        );
        mockManagerClient.getStorageStats.mockResolvedValue(
          storageStatsFixture,
        );

        // supertest sends the request only once it is awaited or chained.
        const pending = request(buildApp())
          .get('/_api/admin/vault/status')
          .then((r) => r);
        // Storage stats is requested although /health has not answered yet.
        await vi.waitFor(() =>
          expect(mockManagerClient.getStorageStats).toHaveBeenCalled(),
        );
        releaseHealth();
        const res = await pending;

        expect(res.body.data.storageStats).toMatchObject({ namespaceCount: 5 });
        expect(res.body.data.versionMismatch).toBe(false);
      });

      it('returns the retry state recorded in vault_sync_state, serialized', async () => {
        mockBootstrapper.getStatus.mockResolvedValue(doneStatus);
        mockManagerClient.getStorageStats.mockResolvedValue(
          storageStatsFixture,
        );
        mockSyncState.read.mockResolvedValue(
          syncStateFixture({
            applyRetry: {
              op: 'place-pages',
              attempts: 3,
              since: new Date('2026-01-01T00:00:00Z'),
              lastError: 'disk full',
            },
          }),
        );

        const res = await request(buildApp()).get('/_api/admin/vault/status');

        expect(res.body.data.applyRetry).toEqual({
          op: 'place-pages',
          attempts: 3,
          since: '2026-01-01T00:00:00.000Z',
          lastError: 'disk full',
        });
      });

      it('reports a null retry state when there is no sync state document yet', async () => {
        mockBootstrapper.getStatus.mockResolvedValue({
          ...doneStatus,
          state: 'pending',
        });
        mockManagerClient.getStorageStats.mockResolvedValue(
          storageStatsFixture,
        );
        mockSyncState.read.mockResolvedValue(null);

        const res = await request(buildApp()).get('/_api/admin/vault/status');

        expect(res.body.data.applyRetry).toBeNull();
        expect(res.body.data.readiness).toEqual({
          kind: 'rebuild-required',
        });
      });
    });

    it('reports isStaleRunner=false while a run is progressing', async () => {
      mockBootstrapper.getStatus.mockResolvedValue({
        ...doneStatus,
        state: 'running',
        completedAt: null,
        heartbeatAt: new Date('2026-01-01T00:00:00Z'),
        isStaleRunner: false,
      });
      mockManagerClient.getStorageStats.mockResolvedValue(storageStatsFixture);

      const app = buildApp();
      const res = await request(app).get('/_api/admin/vault/status');

      expect(res.status).toBe(200);
      expect(res.body.data.isStaleRunner).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // POST /bootstrap — endpoint removed (admin UI Prepare button was equivalent
  // to Wipe and confusing; bootstrap from admin is only via /wipe now).
  // -------------------------------------------------------------------------

  describe('POST /bootstrap (removed)', () => {
    it('returns 404 (endpoint no longer exists)', async () => {
      const app = buildApp();
      const res = await request(app).post('/_api/admin/vault/bootstrap');
      expect(res.status).toBe(404);
    });

    it('does not call bootstrapper.start when /bootstrap is hit', async () => {
      const app = buildApp();
      await request(app).post('/_api/admin/vault/bootstrap');
      expect(mockBootstrapper.start).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // PUT /enabled — endpoint removed (VAULT_ENABLED is env-only, no runtime toggle)
  // -------------------------------------------------------------------------

  describe('PUT /enabled (removed)', () => {
    it('returns 404 (endpoint no longer exists)', async () => {
      const app = buildApp();
      const res = await request(app)
        .put('/_api/admin/vault/enabled')
        .send({ enabled: true });

      expect(res.status).toBe(404);
    });
  });

  // -------------------------------------------------------------------------
  // POST /wipe — kill switch (admin-force-wipe)
  // -------------------------------------------------------------------------

  describe('POST /wipe', () => {
    it('invokes wipeAndRebootstrap with admin-force-wipe and returns 202', async () => {
      mockBootstrapper.wipeAndRebootstrap.mockImplementation(
        async (opts: { triggerSource: string; onRunning?: () => void }) => {
          // Production behavior: resilience layer eventually fires
          // onRunning. Stub it synchronously so the test does not hang.
          opts.onRunning?.();
        },
      );

      const app = buildApp();
      const res = await request(app).post('/_api/admin/vault/wipe');

      expect(res.status).toBe(202);
      expect(res.body.ok).toBe(true);
      expect(mockBootstrapper.wipeAndRebootstrap).toHaveBeenCalledWith(
        expect.objectContaining({ triggerSource: 'admin-force-wipe' }),
      );
    });

    it('records the wipe with the id and the name of the administrator', async () => {
      mockBootstrapper.wipeAndRebootstrap.mockImplementation(
        async (opts: { triggerSource: string; onRunning?: () => void }) => {
          opts.onRunning?.();
        },
      );
      const administrator = {
        _id: '6500000000000000000000aa',
        username: 'admin',
      };
      const createActivity = vi.fn();

      const app = buildApp(
        { activityService: { createActivity } },
        administrator,
      );
      await request(app).post('/_api/admin/vault/wipe');

      expect(createActivity).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'vault.wipe', user: administrator }),
      );
    });

    it('does NOT return 202 until onRunning has fired', async () => {
      // The route must observe the onRunning callback (state='running'
      // committed in DB) before responding — otherwise SWR revalidate after
      // 202 would race the state transition and the UI would briefly see
      // state='done' even though a wipe is in progress.
      let triggerOnRunning: (() => void) | undefined;
      mockBootstrapper.wipeAndRebootstrap.mockImplementation(
        (opts: { triggerSource: string; onRunning?: () => void }) => {
          return new Promise<void>(() => {
            // Full bootstrap promise never resolves — simulates a long
            // pipeline. The route MUST rely on onRunning to decide when to
            // respond, not on this outer promise.
            triggerOnRunning = () => opts.onRunning?.();
          });
        },
      );

      const app = buildApp();
      // Track whether the response has arrived without awaiting on the
      // request — `request(app).post(...).then(...)` resolves only when the
      // server actually sends the response.
      let responseStatus: number | undefined;
      const responsePromise = request(app)
        .post('/_api/admin/vault/wipe')
        .then((res) => {
          responseStatus = res.status;
          return res;
        });

      // Give the route a tick to call wipeAndRebootstrap and start awaiting.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mockBootstrapper.wipeAndRebootstrap).toHaveBeenCalledTimes(1);
      // Before onRunning fires, the response must NOT have been sent.
      expect(responseStatus).toBeUndefined();

      // Fire onRunning — the route should now respond.
      triggerOnRunning?.();

      const res = await responsePromise;
      expect(res.status).toBe(202);
    });

    it('returns 500 when wipeAndRebootstrap rejects before onRunning fires', async () => {
      mockBootstrapper.wipeAndRebootstrap.mockImplementation(() =>
        Promise.reject(new Error('startup failure')),
      );

      const app = buildApp();
      const res = await request(app).post('/_api/admin/vault/wipe');

      expect(res.status).toBe(500);
      expect(res.body.ok).toBe(false);
    });

    it('returns 409 when a bootstrap is already running', async () => {
      const { BootstrapAlreadyRunningError } = await import(
        '../services/vault-bootstrapper'
      );
      mockBootstrapper.wipeAndRebootstrap.mockImplementation(() =>
        Promise.reject(new BootstrapAlreadyRunningError()),
      );

      const app = buildApp();
      const res = await request(app).post('/_api/admin/vault/wipe');

      expect(res.status).toBe(409);
      expect(res.body.ok).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // GET /resilience-status
  // -------------------------------------------------------------------------

  describe('GET /resilience-status', () => {
    it('applies auth middleware when crowi is provided', async () => {
      mockBootstrapper.getResilienceStatus.mockResolvedValue(
        resilienceStatusFixture,
      );

      const mockCrowi = {};
      const app = express();
      app.use(express.json());
      app.use(
        '/_api/admin/vault',
        createVaultAdminRouter({
          bootstrapper: mockBootstrapper,
          managerClient: mockManagerClient,
          reconcileRuns: mockReconcileRuns,
          fullReconcileIntervalMs: () => FULL_RECONCILE_INTERVAL_MS,
          crowi: mockCrowi,
        }),
      );

      await request(app).get('/_api/admin/vault/resilience-status');

      // Both middleware factories must have been called with the crowi instance.
      expect(loginRequiredFactory).toHaveBeenCalledWith(mockCrowi);
      expect(adminRequiredFactory).toHaveBeenCalledWith(mockCrowi);
    });

    it('returns 200 with full ResilienceStatus on success', async () => {
      mockBootstrapper.getResilienceStatus.mockResolvedValue(
        resilienceStatusFixture,
      );

      const app = buildApp();
      const res = await request(app).get('/_api/admin/vault/resilience-status');

      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.data.bootstrap.state).toBe('done');
      expect(res.body.data.bootstrap.processed).toBe(1000);
      expect(res.body.data.retry).toMatchObject({ attemptNo: 2 });
      expect(res.body.data.lastTriggerSource).toBe('startup');
      expect(res.body.data.forceWarningActive).toBe(false);
    });

    describe('fullReconcile', () => {
      const startedAt = new Date('2026-02-01T00:00:00Z');
      const doneRun: VaultReconcileRunView = {
        runId: 'run-1',
        scope: { kind: 'all' },
        isRebuild: false,
        placedPageCount: 42,
        startedAt,
        status: 'done',
        completedAt: new Date('2026-02-01T00:10:00Z'),
      };

      it('returns the latest full run and the next scheduled time', async () => {
        mockBootstrapper.getResilienceStatus.mockResolvedValue(
          resilienceStatusFixture,
        );
        mockReconcileRuns.findLatestFullRun.mockResolvedValue(doneRun);

        const res = await request(buildApp()).get(
          '/_api/admin/vault/resilience-status',
        );

        expect(res.body.data.fullReconcile.lastRun).toMatchObject({
          runId: 'run-1',
          status: 'done',
          placedPageCount: 42,
          startedAt: '2026-02-01T00:00:00.000Z',
        });
        expect(res.body.data.fullReconcile.nextDueAt).toBe(
          new Date(
            startedAt.getTime() + FULL_RECONCILE_INTERVAL_MS,
          ).toISOString(),
        );
        // The existing resilience fields are untouched.
        expect(res.body.data.bootstrap.state).toBe('done');
      });

      it('returns a failed run with its reason', async () => {
        mockBootstrapper.getResilienceStatus.mockResolvedValue(
          resilienceStatusFixture,
        );
        mockReconcileRuns.findLatestFullRun.mockResolvedValue({
          ...doneRun,
          status: 'failed',
          failure: { kind: 'error', message: 'boom' },
        });

        const res = await request(buildApp()).get(
          '/_api/admin/vault/resilience-status',
        );

        expect(res.body.data.fullReconcile.lastRun.status).toBe('failed');
        expect(res.body.data.fullReconcile.lastRun.failure).toEqual({
          kind: 'error',
          message: 'boom',
        });
      });

      it('computes the next time with the default interval when the configured one is not positive', async () => {
        mockBootstrapper.getResilienceStatus.mockResolvedValue(
          resilienceStatusFixture,
        );
        mockReconcileRuns.findLatestFullRun.mockResolvedValue(doneRun);

        const app = express();
        app.use(
          '/_api/admin/vault',
          createVaultAdminRouter({
            bootstrapper: mockBootstrapper,
            managerClient: mockManagerClient,
            readSyncState: mockSyncState.read,
            reconcileRuns: mockReconcileRuns,
            fullReconcileIntervalMs: () => 0,
          }),
        );
        const res = await request(app).get(
          '/_api/admin/vault/resilience-status',
        );

        expect(res.body.data.fullReconcile.nextDueAt).toBe(
          new Date(startedAt.getTime() + 86_400_000).toISOString(),
        );
      });

      it('still answers, with a null fullReconcile, when the latest run cannot be read', async () => {
        mockBootstrapper.getResilienceStatus.mockResolvedValue(
          resilienceStatusFixture,
        );
        mockReconcileRuns.findLatestFullRun.mockRejectedValue(
          new Error('db down'),
        );

        const res = await request(buildApp()).get(
          '/_api/admin/vault/resilience-status',
        );

        expect(res.status).toBe(200);
        expect(res.body.data.fullReconcile).toBeNull();
        expect(res.body.data.bootstrap.state).toBe('done');
      });

      it('returns nulls when no full reconcile has ever run', async () => {
        mockBootstrapper.getResilienceStatus.mockResolvedValue(
          resilienceStatusFixture,
        );

        const res = await request(buildApp()).get(
          '/_api/admin/vault/resilience-status',
        );

        expect(res.body.data.fullReconcile).toEqual({
          lastRun: null,
          nextDueAt: null,
        });
      });

      it('does not return the removed drift payload', async () => {
        mockBootstrapper.getResilienceStatus.mockResolvedValue(
          resilienceStatusFixture,
        );

        const res = await request(buildApp()).get(
          '/_api/admin/vault/resilience-status',
        );

        expect(res.body.data).not.toHaveProperty('drift');
      });
    });

    it('returns 500 when getResilienceStatus throws', async () => {
      mockBootstrapper.getResilienceStatus.mockRejectedValue(
        new Error('DB connection error'),
      );

      const app = buildApp();
      const res = await request(app).get('/_api/admin/vault/resilience-status');

      expect(res.status).toBe(500);
      expect(res.body.ok).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // POST /retry/abort
  // -------------------------------------------------------------------------

  describe('POST /retry/abort', () => {
    it('applies auth middleware when crowi is provided', async () => {
      mockBootstrapper.getStatus.mockResolvedValue({
        ...doneStatus,
        state: 'failed',
      });
      mockBootstrapper.abortAutoRetry.mockResolvedValue(undefined);

      const mockCrowi = {};
      const app = express();
      app.use(express.json());
      app.use(
        '/_api/admin/vault',
        createVaultAdminRouter({
          bootstrapper: mockBootstrapper,
          managerClient: mockManagerClient,
          crowi: mockCrowi,
        }),
      );

      await request(app).post('/_api/admin/vault/retry/abort');

      expect(loginRequiredFactory).toHaveBeenCalledWith(mockCrowi);
      expect(adminRequiredFactory).toHaveBeenCalledWith(mockCrowi);
    });

    it('returns 200 with aborted:true when bootstrap is in failed state', async () => {
      mockBootstrapper.getStatus.mockResolvedValue({
        ...doneStatus,
        state: 'failed',
      });
      mockBootstrapper.abortAutoRetry.mockResolvedValue(undefined);

      const app = buildApp();
      const res = await request(app).post('/_api/admin/vault/retry/abort');

      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.data).toMatchObject({ aborted: true });
      expect(mockBootstrapper.abortAutoRetry).toHaveBeenCalledOnce();
    });

    it('returns 200 with aborted:true when bootstrap is in retrying state', async () => {
      mockBootstrapper.getStatus.mockResolvedValue({
        ...doneStatus,
        state: 'retrying',
      });
      mockBootstrapper.abortAutoRetry.mockResolvedValue(undefined);

      const app = buildApp();
      const res = await request(app).post('/_api/admin/vault/retry/abort');

      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.data).toMatchObject({ aborted: true });
    });

    it('returns 409 when bootstrap is not in a retriable state', async () => {
      mockBootstrapper.getStatus.mockResolvedValue({
        ...doneStatus,
        state: 'idle',
      });

      const app = buildApp();
      const res = await request(app).post('/_api/admin/vault/retry/abort');

      expect(res.status).toBe(409);
      expect(res.body.ok).toBe(false);
      expect(res.body.error).toMatch(/cannot abort retry/i);
      // abortAutoRetry must NOT be called when not in a retriable state.
      expect(mockBootstrapper.abortAutoRetry).not.toHaveBeenCalled();
    });

    it('returns 500 when getStatus throws', async () => {
      mockBootstrapper.getStatus.mockRejectedValue(new Error('DB error'));

      const app = buildApp();
      const res = await request(app).post('/_api/admin/vault/retry/abort');

      expect(res.status).toBe(500);
      expect(res.body.ok).toBe(false);
    });
  });
});
