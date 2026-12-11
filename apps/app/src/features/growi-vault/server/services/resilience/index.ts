/**
 * resilience/index.ts — public barrel for the vault resilience layer.
 *
 * This is the ONLY entry point for external consumers. Internal modules
 * (state-machine, heartbeat, trigger-resolver, retry-policy, runner, drift-detector)
 * are NOT re-exported — callers must go through this barrel.
 *
 * Exported surface:
 *   - createVaultResilienceLayer(deps): VaultResilienceLayer   (factory)
 *   - VaultResilienceLayerDeps                                  (dep interface)
 *   - VaultResilienceLayer                                      (return interface)
 *   - ResilienceStatus / BootstrapStatus / RetryStatus / DriftStatus  (status types)
 */

import type { VaultInstructionModel } from '~/features/growi-vault/server/models/vault-instruction';
import type { VaultSyncStateModel } from '~/features/growi-vault/server/models/vault-sync-state';
import loggerFactory from '~/utils/logger';

import { createRenameGate } from '../rename-gate';
import type {
  BootstrapRunnerDeps,
  VaultResilienceLayer,
} from './bootstrap-runner';
import { createBootstrapRunner } from './bootstrap-runner';
import { createDriftDetector, type DriftDetectorDeps } from './drift-detector';
import type { RetryConfig } from './retry-policy';

const logger = loggerFactory('growi:features:growi-vault:service:resilience');

// ---------------------------------------------------------------------------
// Re-export status types and the VaultResilienceLayer interface.
// These are the only symbols that cross the barrel boundary.
// ---------------------------------------------------------------------------

export type {
  BootstrapStatus,
  DriftStatus,
  ResilienceStatus,
  RetryStatus,
  VaultResilienceLayer,
} from './bootstrap-runner';
export { BootstrapAlreadyRunningError } from './bootstrap-runner';
/**
 * The runner-liveness rule is part of the public surface because the startup
 * normalization (features/growi-vault/server/index.ts) has to apply the *same*
 * definition of "abandoned run" that getStatus reports. Sharing the predicate
 * keeps those two from drifting apart.
 */
export { isStaleBootstrapRunner } from './runner-liveness';

// ---------------------------------------------------------------------------
// Factory dependency interface
// ---------------------------------------------------------------------------

/**
 * Dependency interface for createVaultResilienceLayer.
 *
 * Callers inject Mongoose models, the instruction writer, and a configManager.
 * The factory extracts all numeric config values and constructs the internal
 * sub-module dependency graphs.
 */
export interface VaultResilienceLayerDeps {
  /** VaultSyncState Mongoose model. */
  vaultSyncState: Pick<
    VaultSyncStateModel,
    'findOneAndUpdate' | 'findOne' | 'updateOne'
  >;

  /** Writes the bootstrap's rebuild instruction. */
  writeInstruction: BootstrapRunnerDeps['writeInstruction'];

  /** VaultInstruction Mongoose model: whether a rebuild still waits, and the drift detector's writes. */
  vaultInstruction: Pick<VaultInstructionModel, 'create' | 'findPendingRunIds'>;

  /** Read model of vault-manager's reconcile runs, which the bootstrap waits on. */
  vaultReconcileRun: BootstrapRunnerDeps['vaultReconcileRun'];

  /** The drift detector's inputs, until task 5.3 replaces it with the full reconcile. */
  driftDetector: Pick<DriftDetectorDeps, 'pageModel' | 'namespaceMapper'>;

  /**
   * Configuration manager used to read all resilience-related config values.
   * Typed as a minimal interface so consumers do not need to import the full
   * configManager type.
   */
  configManager: {
    getConfig(key: 'app:vaultBootstrapOnStart'): 'true' | 'false' | 'force';
    getConfig(key: 'app:vaultBootstrapRetryMax'): number;
    getConfig(key: 'app:vaultBootstrapRetryBaseMs'): number;
    getConfig(key: 'app:vaultBootstrapRetryMaxMs'): number;
    getConfig(key: 'app:vaultBootstrapHeartbeatIntervalMs'): number;
    getConfig(key: 'app:vaultBootstrapHeartbeatStaleMs'): number;
    getConfig(key: 'app:vaultDriftDetectionIntervalMs'): number;
    getConfig(key: 'app:vaultDriftMaxPagesPerTick'): number;
  };

  /** Optional audit log activity factory. */
  createActivity?: (data: unknown) => Promise<unknown>;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * createVaultResilienceLayer — top-level factory that assembles the full
 * vault resilience layer from config-level dependencies.
 *
 * Internal wiring:
 *   1. Extracts numeric config values from configManager.
 *   2. Constructs RetryConfig, heartbeat config, and drift config objects.
 *   3. Calls createBootstrapRunner(...) to obtain the core VaultResilienceLayer.
 *   4. Calls createDriftDetector(...) to obtain the DriftDetector.
 *   5. Returns a combined VaultResilienceLayer that:
 *      - Delegates bootstrap(), initOnStartup(), getStatus(), abortAutoRetry() to the runner.
 *      - On stop(): calls both runner.stop() and driftDetector.stop().
 *
 * Barrel design principle: consumers import ONLY from this barrel. The runner,
 * drift detector, heartbeat, state machine, trigger resolver, and retry policy
 * are internal implementation details and MUST NOT be imported directly.
 */
export function createVaultResilienceLayer(
  deps: VaultResilienceLayerDeps,
): VaultResilienceLayer {
  const {
    vaultSyncState,
    writeInstruction,
    vaultInstruction,
    vaultReconcileRun,
    configManager,
    createActivity,
  } = deps;

  // -------------------------------------------------------------------------
  // Step 1: Extract config values
  // -------------------------------------------------------------------------

  const bootstrapOnStart = configManager.getConfig('app:vaultBootstrapOnStart');

  const retryConfig: RetryConfig = {
    maxAttempts: configManager.getConfig('app:vaultBootstrapRetryMax'),
    baseBackoffMs: configManager.getConfig('app:vaultBootstrapRetryBaseMs'),
    maxBackoffMs: configManager.getConfig('app:vaultBootstrapRetryMaxMs'),
  };

  const heartbeatIntervalMs = configManager.getConfig(
    'app:vaultBootstrapHeartbeatIntervalMs',
  );
  const heartbeatStaleMs = configManager.getConfig(
    'app:vaultBootstrapHeartbeatStaleMs',
  );
  const driftIntervalMs = configManager.getConfig(
    'app:vaultDriftDetectionIntervalMs',
  );
  const driftMaxPagesPerTick = configManager.getConfig(
    'app:vaultDriftMaxPagesPerTick',
  );

  // -------------------------------------------------------------------------
  // Step 2: Assemble sub-modules
  // -------------------------------------------------------------------------

  const runnerDeps: BootstrapRunnerDeps = {
    vaultSyncState,
    writeInstruction,
    vaultReconcileRun,
    isRebuildPending: async (runId) =>
      (await vaultInstruction.findPendingRunIds('rebuild', [runId])).length > 0,
    retryConfig,
    heartbeatIntervalMs,
    heartbeatStaleMs,
    createActivity: createActivity as BootstrapRunnerDeps['createActivity'],
    // Read the env value lazily so getStatus() reflects the *current* value
    // (configManager may be updated at runtime — though in practice the env
    // is fixed at process start, this keeps the AND check honest).
    getBootstrapOnStartEnv: () =>
      configManager.getConfig('app:vaultBootstrapOnStart'),
  };

  const runner = createBootstrapRunner(runnerDeps);

  const driftDetector = createDriftDetector({
    ...deps.driftDetector,
    vaultSyncState,
    vaultInstruction,
    renameGate: createRenameGate(),
    maxPagesPerTick: driftMaxPagesPerTick,
    intervalMs: driftIntervalMs,
    createActivity,
  });

  // -------------------------------------------------------------------------
  // Step 3: Return combined VaultResilienceLayer
  // -------------------------------------------------------------------------

  return {
    bootstrap: (opts) => runner.bootstrap(opts),

    /**
     * Startup initialisation:
     *  - 'true': runs runner.initOnStartup(), which ensures the singleton doc
     *    exists and then bootstraps, or resumes waiting for a rebuild a
     *    previous process left in 'verifying'. Returns once the run waits for
     *    vault-manager (or has ended or decided not to run): the rebuild itself,
     *    which can take hours on a large wiki, is waited for in the background.
     *  - 'force': fires bootstrap('env-force') as a background task.
     *  - otherwise: resumes waiting for a rebuild left in 'verifying' in the
     *    background, so a restart never strands the bootstrap there (req 7.4).
     *  - The drift detector always starts.
     */
    async initOnStartup(): Promise<void> {
      if (bootstrapOnStart === 'true') {
        await new Promise<void>((resolve, reject) => {
          let waiting = false;
          runner
            .initOnStartup({
              onWaiting: () => {
                waiting = true;
                resolve();
              },
            })
            .then(resolve, (err) => {
              if (waiting) {
                logger.error({ err }, 'Startup bootstrap threw an error');
              } else {
                reject(err);
              }
            });
        });
      } else if (bootstrapOnStart === 'force') {
        // runner.initOnStartup() hardcodes env-true; for force we call bootstrap
        // directly so the trigger resolver sees envValue='force' → forceWipe.
        runner.bootstrap({ triggerSource: 'env-force' }).catch((err) => {
          // Error already logged by runner internally; suppress unhandled rejection at barrel boundary.
          void err;
        });
      } else {
        runner.resumeWaiting().catch((err) => {
          logger.error({ err }, 'Resuming the bootstrap wait threw an error');
        });
      }
      // Drift detector always starts so it can sweep once bootstrapState reaches 'done'.
      driftDetector.start();
    },

    getStatus: () => runner.getStatus(),

    abortAutoRetry: () => runner.abortAutoRetry(),

    async stop(): Promise<void> {
      await runner.stop();
      await driftDetector.stop();
    },
  };
}
