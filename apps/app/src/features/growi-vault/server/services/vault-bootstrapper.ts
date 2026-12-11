/**
 * vault-bootstrapper.ts — facade over the vault resilience layer.
 *
 * Assembles the production dependencies (models, instruction writer, config)
 * so that consumers (vault-admin route, features/growi-vault/server/index.ts,
 * the vault E2E setup) only call createVaultBootstrapper().
 */

import mongoose from 'mongoose';

import { VaultInstruction } from '~/features/growi-vault/server/models/vault-instruction';
import { VaultReconcileRun } from '~/features/growi-vault/server/models/vault-reconcile-run';
import { VaultSyncState } from '~/features/growi-vault/server/models/vault-sync-state';
import type { PageDocument, PageModel } from '~/server/models/page';
import { configManager } from '~/server/service/config-manager';
import loggerFactory from '~/utils/logger';

import {
  createVaultResilienceLayer,
  type ResilienceStatus,
} from './resilience/index';
import { writeInstruction } from './vault-instruction-writer';
import { vaultNamespaceMapper } from './vault-namespace-mapper';

export { BootstrapAlreadyRunningError } from './resilience/index';

export type { ResilienceStatus };

const logger = loggerFactory(
  'growi:features:growi-vault:service:vault-bootstrapper',
);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * BootstrapStatus — backward-compatible type alias for ResilienceStatus['bootstrap'].
 *
 * Consumers that import BootstrapStatus from this module will get the same type
 * as ResilienceStatus.bootstrap from the resilience layer.
 */
export type BootstrapStatus = ResilienceStatus['bootstrap'];

/**
 * VaultBootstrapper — public interface for consumers.
 *
 * The getStatus() return type is intentionally kept as BootstrapStatus (the
 * bootstrap-only subset of ResilienceStatus) so that existing callers that
 * access status.state, status.processed, etc. at the top level continue to work.
 *
 * initOnStartup() and stop() expose the resilience layer lifecycle to the
 * vault feature initialisation in index.ts (task 5.2):
 *   - initOnStartup(): reads env var, dispatches bootstrap if needed, starts drift detector.
 *   - stop(): stops heartbeat and drift scheduler on graceful shutdown.
 */
export interface VaultBootstrapper {
  /**
   * Rebuild the vault: write a `rebuild` instruction, which makes vault-manager
   * wipe the vault and place every page again, and wait for its run. This is
   * the only admin-triggered bootstrap entry point.
   *
   * `onRunning` fires once state='running' is committed. The promise settles
   * when the run has ended; failures surface via bootstrapState='failed', not
   * through this promise.
   */
  wipeAndRebootstrap(opts: {
    triggerSource: 'admin-force-wipe';
    onRunning?: () => void;
  }): Promise<void>;
  getStatus(): Promise<BootstrapStatus>;
  /** Return the full ResilienceStatus (bootstrap + retry + drift + trigger info). */
  getResilienceStatus(): Promise<ResilienceStatus>;
  /** Abort the current auto-retry schedule. */
  abortAutoRetry(): Promise<void>;
  initOnStartup(): Promise<void>;
  stop(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/** Creates a VaultBootstrapper backed by the vault resilience layer. */
export const createVaultBootstrapper = (): VaultBootstrapper => {
  // The page model is resolved on use, not at factory time, so tests can set up mocks first.
  const getPageModel = () => mongoose.model<PageDocument, PageModel>('Page');

  const resilienceLayer = createVaultResilienceLayer({
    vaultSyncState: VaultSyncState,
    writeInstruction,
    vaultInstruction: VaultInstruction,
    vaultReconcileRun: VaultReconcileRun,
    // Only the drift detector reads pages and maps namespaces; task 5.3
    // replaces it with the scheduled full reconcile.
    driftDetector: {
      pageModel: {
        find: (
          query: object,
          projection?: object | null,
          options?: object | null,
        ) => getPageModel().find(query as never, projection, options),
      },
      namespaceMapper: vaultNamespaceMapper,
    },
    configManager,
  });

  logger.debug(
    'VaultBootstrapper facade created (delegates to resilience layer)',
  );

  return {
    /**
     * Rebuild. Used by the admin UI "Wipe Vault" kill switch.
     *
     * Delegates to the resilience layer's bootstrap() with the dedicated
     * 'admin-force-wipe' triggerSource so audit logs can distinguish admin
     * action from env-driven bootstrap.
     */
    async wipeAndRebootstrap(opts: {
      triggerSource: 'admin-force-wipe';
      onRunning?: () => void;
    }): Promise<void> {
      await resilienceLayer.bootstrap({
        triggerSource: opts.triggerSource,
        onRunning: opts.onRunning,
      });
    },

    /**
     * Return the current bootstrap status from the resilience layer.
     *
     * Returns the bootstrap subset of ResilienceStatus to maintain backward
     * compatibility with callers that access status.state, status.processed, etc.
     */
    async getStatus(): Promise<BootstrapStatus> {
      const status = await resilienceLayer.getStatus();
      return status.bootstrap;
    },

    /**
     * Return the full ResilienceStatus (bootstrap + retry + drift + trigger info).
     *
     * Used by GET /vault/resilience-status to expose the complete status to the
     * admin UI without losing any resilience layer fields.
     */
    getResilienceStatus(): Promise<ResilienceStatus> {
      return resilienceLayer.getStatus();
    },

    /**
     * Abort the current auto-retry schedule.
     *
     * Delegates to the resilience layer which persists the abort flag and
     * downgrades 'escalated' → 'failed' so operators can inspect the state.
     */
    async abortAutoRetry(): Promise<void> {
      await resilienceLayer.abortAutoRetry();
    },

    /**
     * Startup lifecycle: reads env var, dispatches bootstrap with the right
     * trigger source if enabled, and always starts the drift detector.
     *
     * Delegates to resilienceLayer.initOnStartup() which handles the env-aware
     * dispatch logic internally.
     */
    async initOnStartup(): Promise<void> {
      await resilienceLayer.initOnStartup();
    },

    /**
     * Stop lifecycle: halts heartbeat and drift scheduler.
     *
     * Must be called on graceful shutdown (SIGTERM / SIGINT) to release
     * setInterval handles so the process can exit cleanly.
     */
    async stop(): Promise<void> {
      await resilienceLayer.stop();
    },
  };
};

export { createVaultBootstrapper as vaultBootstrapperFactory };
