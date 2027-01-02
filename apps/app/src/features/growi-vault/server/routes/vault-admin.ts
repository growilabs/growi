import type { IUserHasId } from '@growi/core/dist/interfaces';
import type {
  StorageStatsResponse,
  VaultApplyRetry,
  VaultReconcileRunView,
} from '@growi/core/dist/interfaces/vault';
import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import type { Router } from 'express';
import express from 'express';

import adminRequiredFactory from '~/server/middlewares/admin-required';
import loginRequiredFactory from '~/server/middlewares/login-required';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import type ActivityService from '~/server/service/activity';
import { configManager } from '~/server/service/config-manager';
import loggerFactory from '~/utils/logger';

import type { VaultReconcileRunModel } from '../models/vault-reconcile-run';
import { VaultReconcileRun } from '../models/vault-reconcile-run';
import { VaultSyncState } from '../models/vault-sync-state';
import type { VaultReconcileService } from '../services/reconcile';
import { computeNextDueAt } from '../services/resilience';
import type {
  ResilienceStatus,
  VaultBootstrapper,
} from '../services/vault-bootstrapper';
import {
  BootstrapAlreadyRunningError,
  vaultBootstrapperFactory,
} from '../services/vault-bootstrapper';
import type { VaultManagerClient } from '../services/vault-manager-client';
import { vaultManagerClient as defaultManagerClient } from '../services/vault-manager-client';
import { decideReadiness } from '../services/vault-readiness';
import { vaultSettingsService } from '../services/vault-settings-service';
import { respondReconcileRejected } from './reconcile-rejection';

const logger = loggerFactory('growi:features:growi-vault:routes:vault-admin');

// ============================================================================
// Types
// ============================================================================

/**
 * Dependencies injected into the VaultAdminRouter factory.
 * Explicit injection allows unit tests to supply stubs without touching singletons.
 */
export interface VaultAdminRouterDeps {
  /** VaultBootstrapper instance; defaults to the module-level singleton. */
  readonly bootstrapper?: VaultBootstrapper;
  /** VaultManagerClient instance; defaults to the module-level singleton. */
  readonly managerClient?: VaultManagerClient;
  /**
   * Reads what vault-manager records in vault_sync_state (the content's format
   * version and the instruction it is retrying); null when the document does
   * not exist yet. Defaults to reading the singleton document.
   */
  readonly readSyncState?: () => Promise<SyncStateSnapshot | null>;
  /** Read model of vault-manager's reconcile runs; defaults to the model. */
  readonly reconcileRuns?: Pick<VaultReconcileRunModel, 'findLatestFullRun'>;
  /** Configured interval of the scheduled full reconcile. */
  readonly fullReconcileIntervalMs?: () => number;
  /**
   * VaultReconcileService instance for admin-triggered reconcile endpoints.
   * Must be provided at runtime (wired in task 3.3). When omitted, the reconcile
   * endpoints return 500 (service not initialised).
   */
  readonly reconcileService?: VaultReconcileService;
  /**
   * Crowi instance used to build admin-required middleware.
   * When omitted the router skips loginRequired/adminRequired (test mode only).
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly crowi?: any;
}

interface SyncStateSnapshot {
  readonly contentFormatVersion?: number | null;
  readonly applyRetry?: VaultApplyRetry | null;
}

const readSingletonSyncState = (): Promise<SyncStateSnapshot | null> =>
  VaultSyncState.findOne({ _id: 'singleton' })
    .select('contentFormatVersion applyRetry')
    .lean<SyncStateSnapshot>()
    .exec();

interface ManagerFormat {
  readonly managerFormatVersion: number | null;
  readonly versionMismatch: boolean;
}

/**
 * Reads vault-manager's format version from its /health answer. The status page
 * must stay usable while vault-manager is down, so a failed read is "unknown"
 * and not a mismatch. An answer without a version comes from a vault-manager
 * older than this format check, which does not match this GROWI (requirement 9.4).
 */
const interpretHealth = (
  health: Awaited<ReturnType<VaultManagerClient['getHealth']>>,
): ManagerFormat =>
  typeof health.formatVersion === 'number'
    ? {
        managerFormatVersion: health.formatVersion,
        versionMismatch:
          health.formatVersion !== VAULT_PLACEMENT_FORMAT_VERSION,
      }
    : { managerFormatVersion: null, versionMismatch: true };

interface FullReconcileStatus {
  readonly lastRun: VaultReconcileRunView | null;
  readonly nextDueAt: Date | null;
}

// ============================================================================
// Factory
// ============================================================================

/**
 * Create an Express router that exposes the admin-only Vault management API.
 *
 * Endpoints:
 *   GET  /_api/v3/vault/status             — bootstrap status, readiness, format version, retry state + storage stats
 *   POST /_api/v3/vault/wipe               — admin-triggered bootstrap (forceWipe + re-bootstrap)
 *   POST /_api/v3/vault/reconcile          — admin-triggered reconcile
 *   GET  /_api/v3/vault/reconcile-history  — paginated reconcile history (admin)
 *
 * Note: POST /_api/v3/vault/bootstrap was intentionally removed — see body comment.
 */
export const createVaultAdminRouter = (
  deps: VaultAdminRouterDeps = {},
): Router => {
  const {
    crowi,
    bootstrapper: injectedBootstrapper,
    managerClient: injectedManagerClient = defaultManagerClient,
    readSyncState = readSingletonSyncState,
    reconcileRuns = VaultReconcileRun,
    fullReconcileIntervalMs = () =>
      configManager.getConfig('app:vaultFullReconcileIntervalMs'),
    reconcileService,
  } = deps;

  // Resolve the bootstrapper: prefer injected, fall back to a default one.
  const bootstrapper = injectedBootstrapper ?? vaultBootstrapperFactory();

  const router = express.Router();

  // Build auth middleware when crowi is available (skipped in unit tests).
  const authMiddlewares =
    crowi != null
      ? [loginRequiredFactory(crowi), adminRequiredFactory(crowi)]
      : [];

  // --------------------------------------------------------------------------
  // GET /status
  // --------------------------------------------------------------------------

  /**
   * Return the current bootstrap status and, if available, storage statistics
   * fetched from vault-manager.
   *
   * Even when vault-manager is unreachable the bootstrap status is still returned
   * so the admin UI can display progress information without an error.
   */
  router.get('/status', ...authMiddlewares, async (_req, res) => {
    try {
      // Both vault-manager reads are non-fatal: the admin UI can render the
      // bootstrap status without them, and none of the reads waits for another.
      const [bootstrapStatus, syncState, [healthResult, statsResult]] =
        await Promise.all([
          bootstrapper.getStatus(),
          readSyncState(),
          Promise.allSettled([
            injectedManagerClient.getHealth(),
            injectedManagerClient.getStorageStats(),
          ]),
        ]);
      let managerFormat: ManagerFormat = {
        managerFormatVersion: null,
        versionMismatch: false,
      };
      if (healthResult.status === 'fulfilled') {
        managerFormat = interpretHealth(healthResult.value);
      } else {
        logger.warn(
          { err: healthResult.reason },
          'Failed to read /health from vault-manager',
        );
      }
      let storageStats: StorageStatsResponse | null = null;
      if (statsResult.status === 'fulfilled') {
        storageStats = statsResult.value;
      } else {
        logger.warn(
          { err: statsResult.reason },
          'Failed to fetch storage stats from vault-manager',
        );
      }

      // Resolve the env-only feature flag so the admin UI can render it as a
      // read-only status (no UI mutation path exists — VAULT_ENABLED is fixed
      // at deploy time).
      const { enabled: vaultEnabled } =
        await vaultSettingsService.getSettings();

      return res.json({
        ok: true,
        data: {
          vaultEnabled,
          bootstrapState: bootstrapStatus.state,
          processed: bootstrapStatus.processed,
          totalEstimated: bootstrapStatus.totalEstimated,
          startedAt: bootstrapStatus.startedAt,
          completedAt: bootstrapStatus.completedAt,
          lastError: bootstrapStatus.lastError,
          heartbeatAt: bootstrapStatus.heartbeatAt,
          // Whether an in-flight state still has a live runner. The admin UI
          // gates its re-bootstrap control on this, so the verdict is computed
          // server-side (the staleness threshold is server config, not
          // something a client should re-derive from heartbeatAt).
          isStaleRunner: bootstrapStatus.isStaleRunner,
          // Whether clones are accepted, and why not (requirements 9.2, 9.4).
          readiness: decideReadiness({
            bootstrapState: bootstrapStatus.state,
            contentFormatVersion: syncState?.contentFormatVersion,
          }),
          managerFormatVersion: managerFormat.managerFormatVersion,
          versionMismatch: managerFormat.versionMismatch,
          // vault-manager records it in vault_sync_state, so it is shown even
          // while vault-manager itself cannot be reached (requirement 5.3).
          applyRetry: syncState?.applyRetry ?? null,
          storageStats,
        },
      });
    } catch (err) {
      logger.error({ err }, 'Failed to retrieve vault status');
      return res
        .status(500)
        .json({ ok: false, error: 'Internal server error' });
    }
  });

  // --------------------------------------------------------------------------
  // POST /bootstrap intentionally NOT provided.
  //
  // The previous "Prepare GROWI Vault" admin button mapped internally to the
  // forceWipe path (`admin-ui` triggerSource → `'force'` envValue → FORCE_WIPE
  // action), making it functionally equivalent to Wipe Vault. Exposing both
  // confused admins into thinking Prepare was non-destructive when it was not.
  //
  // Initial bootstrap: VAULT_BOOTSTRAP_ON_START=true env var (set at deploy).
  // Admin-triggered re-bootstrap: POST /_api/v3/vault/wipe.
  // --------------------------------------------------------------------------

  // --------------------------------------------------------------------------
  // GET /resilience-status
  // --------------------------------------------------------------------------

  // Not fatal, like the storage stats of /status: the rest of the status
  // is still worth showing.
  const readFullReconcile = async (): Promise<FullReconcileStatus | null> => {
    try {
      const lastRun = await reconcileRuns.findLatestFullRun();
      return {
        lastRun,
        nextDueAt: computeNextDueAt(
          lastRun?.startedAt ?? null,
          fullReconcileIntervalMs(),
        ),
      };
    } catch (err) {
      logger.warn({ err }, 'Failed to read the latest full reconcile run');
      return null;
    }
  };

  /**
   * Return the full ResilienceStatus (bootstrap + retry + trigger info).
   *
   * Unlike GET /status (which returns a flat bootstrap-only subset for backward
   * compat), this endpoint exposes the entire ResilienceStatus structure so the
   * admin UI can render retry information without extra round-trips.
   */
  router.get('/resilience-status', ...authMiddlewares, async (_req, res) => {
    try {
      const [resilienceStatus, fullReconcile]: [
        ResilienceStatus,
        FullReconcileStatus | null,
      ] = await Promise.all([
        bootstrapper.getResilienceStatus(),
        readFullReconcile(),
      ]);
      return res.json({
        ok: true,
        data: { ...resilienceStatus, fullReconcile },
      });
    } catch (err) {
      logger.error({ err }, 'Failed to retrieve resilience status');
      return res
        .status(500)
        .json({ ok: false, error: 'Internal server error' });
    }
  });

  // --------------------------------------------------------------------------
  // POST /retry/abort
  // --------------------------------------------------------------------------

  /**
   * Abort the current auto-retry schedule.
   *
   * Returns 409 Conflict when the bootstrap state is not in a retriable state
   * (i.e., not 'failed', 'retrying', or 'escalated'), because aborting retry
   * is meaningless when no retry is active or pending.
   */
  router.post('/retry/abort', ...authMiddlewares, async (_req, res) => {
    try {
      const status = await bootstrapper.getStatus();
      const retriableStates = ['failed', 'retrying', 'escalated'] as const;
      if (
        !retriableStates.includes(
          status.state as (typeof retriableStates)[number],
        )
      ) {
        return res.status(409).json({
          ok: false,
          error: `Cannot abort retry: bootstrap is in '${status.state}' state`,
        });
      }

      await bootstrapper.abortAutoRetry();
      return res.json({ ok: true, data: { aborted: true } });
    } catch (err) {
      logger.error({ err }, 'Failed to abort auto-retry');
      return res
        .status(500)
        .json({ ok: false, error: 'Internal server error' });
    }
  });

  // --------------------------------------------------------------------------
  // POST /wipe — kill switch (admin-force-wipe)
  // --------------------------------------------------------------------------

  /**
   * Wipe all vault repositories and re-bootstrap.
   *
   * Writes a `rebuild` instruction via the resilience layer's forceWipe path;
   * vault-manager wipes the vault and places every page again. While the
   * rebuild is in progress the gateway responds with 503 to all
   * clone / fetch requests, so this also acts as the runtime kill switch.
   *
   * Fire-and-forget: returns 202 immediately and lets the client poll /status.
   */
  router.post('/wipe', ...authMiddlewares, async (req, res) => {
    // Wait for the resilience layer to durably commit state='running'
    // before responding 202. Without this
    // handshake, the client SWR revalidate after 202 would race the state
    // transition and the UI would briefly observe state='done' even though
    // a wipe is mid-flight.
    //
    // The full bootstrap pipeline continues in the background after we
    // respond — failures from there propagate to bootstrapState='failed',
    // which the admin UI observes via /vault/status.
    let resolveRunning: () => void;
    let rejectEarly: (err: unknown) => void;
    const runningSignal = new Promise<void>((resolve, reject) => {
      resolveRunning = resolve;
      rejectEarly = reject;
    });

    let runningSeen = false;
    const wipePromise = bootstrapper.wipeAndRebootstrap({
      triggerSource: 'admin-force-wipe',
      onRunning: () => {
        runningSeen = true;
        resolveRunning();
      },
    });

    // If the wipe promise rejects BEFORE onRunning fires (e.g. DB write
    // failure during the state transition), surface the failure to the
    // route so we can return 500. After onRunning, background failures are
    // logged but not re-thrown — they show up via /vault/status polling.
    wipePromise.catch((err) => {
      logger.error({ err }, 'Vault wipe failed asynchronously');
      if (!runningSeen) {
        rejectEarly(err);
      }
    });

    try {
      await runningSignal;
    } catch (err) {
      if (err instanceof BootstrapAlreadyRunningError) {
        return res.status(409).json({
          ok: false,
          error: 'Cannot wipe: a bootstrap is already running',
        });
      }
      // The wipe rejected before state='running' was committed. The error
      // itself was already logged via the wipePromise.catch handler above.
      return res
        .status(500)
        .json({ ok: false, error: 'Internal server error' });
    }

    // Best-effort audit log — vault.wipe is recorded with the acting user.
    // Failures to write the audit row must not affect the wipe response.
    try {
      const activityService: ActivityService | undefined =
        crowi?.activityService;
      if (activityService?.createActivity != null) {
        // req.user is populated by loginRequired middleware. Express's base
        // Request type doesn't include it, so widen via a local cast.
        const { user } = req as { user?: IUserHasId };
        await activityService.createActivity({
          action: 'vault.wipe',
          user,
          ip: req.ip ?? '127.0.0.1',
        });
      }
    } catch (err) {
      logger.warn({ err }, 'Failed to write vault.wipe audit log');
    }

    return res.status(202).json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // POST /reconcile
  // --------------------------------------------------------------------------

  /**
   * Admin-triggered targeted reconcile.
   *
   * Accepts { targetType, targetPath } and submits to VaultReconcileService
   * with isAdmin: true. Returns 202 on accept or an error HTTP status based on
   * the reject reason:
   *   invalid-target                  → 400
   *   bootstrap-not-done              → 409
   *   page-count-exceeds-*-limit      → 422
   *   *-concurrency-limit             → 429
   *   instruction-write-failed        → 503
   */
  router.post(
    '/reconcile',
    ...authMiddlewares,
    async (req, res: ApiV3Response) => {
      if (reconcileService == null) {
        logger.error('VaultReconcileService is not initialised');
        return res
          .status(500)
          .json({ ok: false, error: 'Reconcile service not available' });
      }

      const { targetType, targetPath } = req.body as {
        targetType: string;
        targetPath: string;
      };

      const user = (req as typeof req & { user?: { _id: string } }).user;
      const userId = user?._id ?? 'unknown';

      try {
        const result = await reconcileService.submit({
          targetType: targetType as 'page' | 'sub-tree',
          targetPath,
          triggeredBy: { userId: String(userId), isAdmin: true },
        });

        if (result.status === 'accepted') {
          return res.status(202).json({ ok: true, data: result });
        }

        return respondReconcileRejected(res, result);
      } catch (err) {
        logger.error({ err }, 'Failed to submit reconcile request');
        return res
          .status(500)
          .json({ ok: false, error: 'Internal server error' });
      }
    },
  );

  // --------------------------------------------------------------------------
  // GET /reconcile-history
  // --------------------------------------------------------------------------

  /**
   * Return paginated reconcile history (admin only).
   *
   * Query params: limit (number), offset (number).
   * Response: { ok: true, data: { entries: ReconcileLogEntry[], total: number } }
   */
  router.get('/reconcile-history', ...authMiddlewares, async (req, res) => {
    if (reconcileService == null) {
      logger.error('VaultReconcileService is not initialised');
      return res
        .status(500)
        .json({ ok: false, error: 'Reconcile service not available' });
    }

    const limit = req.query.limit != null ? Number(req.query.limit) : undefined;
    const offset =
      req.query.offset != null ? Number(req.query.offset) : undefined;

    try {
      const entries = await reconcileService.listHistory({ limit, offset });
      return res.json({
        ok: true,
        data: { entries, total: entries.length },
      });
    } catch (err) {
      logger.error({ err }, 'Failed to retrieve reconcile history');
      return res
        .status(500)
        .json({ ok: false, error: 'Internal server error' });
    }
  });

  return router;
};
