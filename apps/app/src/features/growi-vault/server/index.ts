import type { Router } from 'express';

import { configManager } from '~/server/service/config-manager';
import loggerFactory from '~/utils/logger';

import { VaultInstruction } from './models/vault-instruction';
import { VaultReconcileLog } from './models/vault-reconcile-log';
import { VaultReconcileRun } from './models/vault-reconcile-run';
import { VaultSyncState } from './models/vault-sync-state';
import { createVaultAdminRouter } from './routes/vault-admin';
import { createVaultGatewayRouter } from './routes/vault-gateway';
import { createVaultPageRouter } from './routes/vault-page';
import {
  createHistoryStore,
  createReconcileTargetFinder,
  createVaultReconcileService,
  type VaultReconcileService,
} from './services/reconcile';
import { isStaleBootstrapRunner } from './services/resilience';
import { createVaultBootstrapper } from './services/vault-bootstrapper';
import { writeInstruction } from './services/vault-instruction-writer';
import {
  createVaultPageNotifier,
  type VaultPageNotifier,
} from './services/vault-page-notifier';
import { vaultSettingsService } from './services/vault-settings-service';

export { createVaultAdminRouter } from './routes/vault-admin';
export { createVaultGatewayRouter } from './routes/vault-gateway';

// ---------------------------------------------------------------------------
// Module-level reconcile service singleton (set during initializeVaultFeature)
// ---------------------------------------------------------------------------

/** Module-level singleton set by initializeVaultFeature(). */
let _reconcileService: VaultReconcileService | undefined;

// ---------------------------------------------------------------------------
// Crowi-bound router factories
// ---------------------------------------------------------------------------

/**
 * Create the VaultGatewayRouter wired to the given Crowi instance.
 *
 * Passes the Crowi instance so the router can build the standard middleware
 * chain (maintenanceMode + loginRequiredFactory) — sharing GROWI's single
 * source of truth for authorisation (req 11) — and extracts
 * activityService.createActivity for audit-log events (auth failures, clone
 * prepare/complete) without the router depending on the full Crowi object for
 * logging.
 *
 * @param crowi - The Crowi application instance.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const createVaultGatewayRouterWithDeps = (crowi: any): Router => {
  const createActivity =
    crowi.activityService != null
      ? crowi.activityService.createActivity.bind(crowi.activityService)
      : undefined;

  return createVaultGatewayRouter({ crowi, createActivity });
};

/**
 * Create the VaultAdminRouter wired to the given Crowi instance.
 *
 * Passes the Crowi instance so that the router can build its loginRequired and
 * adminRequired middleware, and creates a VaultBootstrapper for it.
 *
 * @param crowi - The Crowi application instance.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const createVaultAdminRouterWithDeps = (crowi: any): Router => {
  const bootstrapper = createVaultBootstrapper();
  return createVaultAdminRouter({
    crowi,
    bootstrapper,
    reconcileService: _reconcileService,
  });
};

/**
 * Create the VaultPageRouter wired to the given Crowi instance.
 *
 * Passes the module-level reconcileService singleton (set by
 * initializeVaultFeature) so the router can accept user-triggered reconcile
 * requests. When called before initializeVaultFeature the reconcileService
 * will be undefined and the endpoint returns 500 (graceful degradation).
 *
 * @param crowi - The Crowi application instance.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const createVaultPageRouterWithDeps = (crowi: any): Router => {
  return createVaultPageRouter({ crowi, reconcileService: _reconcileService });
};

const logger = loggerFactory('growi:features:growi-vault:server');

// ---------------------------------------------------------------------------
// Resilience layer: startup migration
// ---------------------------------------------------------------------------

/**
 * Fallback heartbeat-staleness threshold for runVaultSyncStateMigration when
 * the caller does not pass one. Mirrors the `app:vaultBootstrapHeartbeatStaleMs`
 * default; production callers pass the configured value explicitly.
 */
const DEFAULT_HEARTBEAT_STALE_MS = 60_000;

/**
 * Run the vault_sync_state startup migration.
 *
 * Idempotent — safe to call on every boot regardless of DB state.
 *
 * Step 1: Ensure the singleton document exists (handles fresh installs).
 *         Uses $setOnInsert so existing documents are never overwritten.
 *
 * Step 2: Back-fill the 14 new resilience fields on pre-migration documents.
 *         The filter `bootstrapRetryAttempts: { $exists: false }` is a
 *         one-time predicate — once migrated the update becomes a no-op.
 *         No upsert option to prevent E11000 on concurrent runs.
 *
 * Step 3: Normalize an in-flight state ('running' / 'verifying') that has no
 *         live runner behind it — see the step 3 body for why the heartbeat,
 *         not the instanceId, decides this. A 'verifying' state that waits on a
 *         rebuild run is left alone: startup resumes the wait.
 *
 * Requirements: 1.11, 3.3
 */
export const runVaultSyncStateMigration = async (opts?: {
  /**
   * Heartbeat age beyond which an in-flight run counts as abandoned. Passed in
   * by the caller (from `app:vaultBootstrapHeartbeatStaleMs`) so this function
   * stays independent of configManager and testable with an explicit value.
   */
  heartbeatStaleMs?: number;
}): Promise<void> => {
  const heartbeatStaleMs = opts?.heartbeatStaleMs ?? DEFAULT_HEARTBEAT_STALE_MS;

  // Step 1: ensure singleton exists (fresh install)
  await VaultSyncState.findOneAndUpdate(
    { _id: 'singleton' },
    {
      $setOnInsert: {
        bootstrapState: 'pending',
        bootstrapStartedAt: null,
        bootstrapCompletedAt: null,
        bootstrapTotalEstimated: null,
        bootstrapProcessed: 0,
        bootstrapLastError: null,
        bootstrapInstanceId: null,
        bootstrapHeartbeatAt: null,
        bootstrapLastTriggerSource: null,
        bootstrapRetryAttempts: 0,
        bootstrapRetryNextAt: null,
        bootstrapRetryAborted: false,
        resumeToken: null,
        lastProcessedAt: null,
        watcherInstanceId: null,
      },
    },
    { upsert: true, new: false },
  );

  // Step 2: back-fill resilience fields on existing pre-migration documents.
  // No upsert — prevents E11000 on concurrent boots.
  await VaultSyncState.updateOne(
    { _id: 'singleton', bootstrapRetryAttempts: { $exists: false } },
    {
      $set: {
        bootstrapInstanceId: null,
        bootstrapHeartbeatAt: null,
        bootstrapLastTriggerSource: null,
        bootstrapRetryAttempts: 0,
        bootstrapRetryNextAt: null,
        bootstrapRetryAborted: false,
      },
    },
  );

  // Step 3: normalize an in-flight state that has no live runner to 'failed'.
  //
  // 'running' / 'verifying' only move forward while the process that owns the
  // run is alive, so after a crash or restart they would stay there forever:
  // the gateway keeps answering 503, the trigger resolver skips 'running'
  // unless VAULT_BOOTSTRAP_ON_START is set, and the admin UI hides its
  // re-bootstrap control while a run looks active. 'failed' is the state
  // operators (and auto-retry) can act on, so we land there.
  //
  // Liveness is decided by the heartbeat, NOT by the presence of an instance
  // id: the id is written at the start of every run and therefore survives the
  // crash, so an id-based check leaves exactly the abandoned runs it should be
  // rescuing. A live peer instance mid-bootstrap keeps its heartbeat fresh and
  // is left untouched.
  //
  // A 'verifying' state with a run id is the exception: vault-manager drives
  // that run, and the bootstrapper resumes waiting for it on startup
  // (growi-vault-page-placement requirement 7.4).
  const doc = await VaultSyncState.findOne({ _id: 'singleton' }).lean();
  const waitsOnRebuildRun =
    doc?.bootstrapState === 'verifying' && doc.bootstrapRunId != null;
  if (
    doc != null &&
    !waitsOnRebuildRun &&
    isStaleBootstrapRunner({
      state: doc.bootstrapState,
      heartbeatAt: doc.bootstrapHeartbeatAt,
      staleThresholdMs: heartbeatStaleMs,
    })
  ) {
    logger.warn(
      {
        bootstrapState: doc.bootstrapState,
        bootstrapHeartbeatAt: doc.bootstrapHeartbeatAt,
        bootstrapInstanceId: doc.bootstrapInstanceId,
      },
      `GROWI Vault: bootstrapState='${doc.bootstrapState}' has no live runner (heartbeat older than ${heartbeatStaleMs}ms); normalizing to 'failed'`,
    );
    await VaultSyncState.updateOne(
      { _id: 'singleton' },
      {
        $set: {
          bootstrapState: 'failed',
          bootstrapLastError: `normalized on startup: state was '${doc.bootstrapState}' with no live runner (heartbeat expired or never written)`,
        },
      },
    );
  }
};

// ---------------------------------------------------------------------------
// Vault feature initialization
// ---------------------------------------------------------------------------

/**
 * Initialize the GROWI Vault feature.
 *
 * This function:
 *  1. Reads the vaultEnabled flag and, if enabled, starts the page notifier,
 *     which turns PageService events into vault instructions.
 *  2. Creates a VaultBootstrapper instance and, when the environment variable
 *     VAULT_BOOTSTRAP_ON_START=true is set, starts a bootstrap run immediately.
 *
 * Must be called after Crowi.init() so that crowi.events.page is ready.
 *
 * @param crowi - The Crowi application instance.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const initializeVaultFeature = async (crowi: any): Promise<void> => {
  // ------------------------------------------------------------------
  // Step 1: Start the page notifier on PageService events
  // ------------------------------------------------------------------
  let settings: Awaited<ReturnType<typeof vaultSettingsService.getSettings>>;
  try {
    settings = await vaultSettingsService.getSettings();
  } catch (err) {
    logger.error(
      { err },
      'Failed to read vault settings; skipping vault initialization',
    );
    return;
  }

  let notifier: VaultPageNotifier | undefined;
  if (settings.enabled) {
    notifier = createVaultPageNotifier({ pageEvent: crowi.events.page });
    notifier.start();
    logger.info('GROWI Vault: page notifier subscribed to PageService events');
  } else {
    logger.info(
      'GROWI Vault: feature is disabled; page notifier not subscribed',
    );
  }

  // ------------------------------------------------------------------
  // Step 1.5: Run startup state migration before bootstrapper dispatch.
  // This is idempotent and must execute on every boot so that:
  //   - fresh installs get a singleton doc with all required fields,
  //   - pre-resilience installs get the 14 new fields back-filled, and
  //   - in-flight states with no live runner are normalized to 'failed'.
  // ------------------------------------------------------------------
  await runVaultSyncStateMigration({
    heartbeatStaleMs: configManager.getConfig(
      'app:vaultBootstrapHeartbeatStaleMs',
    ),
  });

  // ------------------------------------------------------------------
  // Step 2: VaultBootstrapper — BootstrapTriggerResolver-driven startup.
  //
  // initOnStartup() reads VAULT_BOOTSTRAP_ON_START internally and dispatches
  // to the resilience layer with the correct trigger source:
  //   'true'  → bootstrap('env-true')  via trigger resolver (skip if done)
  //   'force' → bootstrap('env-force') via trigger resolver (always wipe)
  //   'false' → no new bootstrap; a wait left in 'verifying' resumes
  //
  // The full reconcile scheduler starts in all cases so that it can write once
  // bootstrapState reaches 'done', regardless of the env value.
  // ------------------------------------------------------------------
  const bootstrapper = createVaultBootstrapper();

  const vaultBootstrapOnStart = configManager.getConfig(
    'app:vaultBootstrapOnStart',
  );
  logger.info(
    `GROWI Vault: VAULT_BOOTSTRAP_ON_START=${vaultBootstrapOnStart} — initialising resilience layer`,
  );

  // initOnStartup() handles trigger resolution and starts the full reconcile scheduler.
  // For env=true: returns once the run waits for vault-manager's rebuild;
  // the wait continues in the background.
  // For env=force / env=false: returns promptly (a forced run, or resuming a
  // wait left in 'verifying', continues in the background).
  await bootstrapper.initOnStartup();

  // ------------------------------------------------------------------
  // Step 3: VaultReconcileService — initialise after resilience layer is ready.
  //
  // createVaultReconcileService wires the acceptance gate, which writes a
  // reconcile instruction and counts running reconciles from the database.
  // Must be created after initOnStartup() so the bootstrapper is ready to
  // answer getStatus() calls (req 4.3).
  // ------------------------------------------------------------------
  // Resolve the Page Mongoose model via its factory; passing `crowi` so the
  // model picks up the crowi-bound schema augmentations defined in
  // ~/server/models/page.
  const pageModelFactory = (await import('~/server/models/page')).default;
  const pageModel = pageModelFactory(crowi);

  // Adapter exposing the bootstrapper as the minimal ReconcileResilienceLayer
  // shape expected by VaultReconcileService. getResilienceStatus() returns the
  // full ResilienceStatus, which already carries a `bootstrap.state` field.
  const reconcileResilienceLayer = {
    getStatus: () => bootstrapper.getResilienceStatus(),
  };

  _reconcileService = createVaultReconcileService({
    targetFinder: createReconcileTargetFinder({ pageModel }),
    historyStore: createHistoryStore({
      vaultReconcileLog: VaultReconcileLog,
      vaultReconcileRun: VaultReconcileRun,
      vaultInstruction: VaultInstruction,
    }),
    writeInstruction,
    resilienceLayer: reconcileResilienceLayer,
    configManager,
  });
  logger.info('GROWI Vault: VaultReconcileService initialised');

  // ------------------------------------------------------------------
  // Graceful shutdown: stop the page notifier, heartbeat, full reconcile
  // scheduler, and reconcile service.
  // ------------------------------------------------------------------
  const stopAll = () => {
    notifier?.stop();
    bootstrapper.stop().catch((err) => {
      logger.error({ err }, 'GROWI Vault: error stopping resilience layer');
    });
    _reconcileService?.stop().catch((err) => {
      logger.error({ err }, 'GROWI Vault: error stopping reconcile service');
    });
  };
  process.once('SIGTERM', stopAll);
  process.once('SIGINT', stopAll);
};
