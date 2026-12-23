import { PlatformExpress } from '@tsed/platform-express';
import mongoose from 'mongoose';

import { checkMongoConnection } from './preflight.js';
import { Server } from './server.js';
import { clearReportedRetry } from './services/instruction-retry-state.js';
import { loadFormatState } from './services/vault-format-gate.js';
import {
  createVaultInstructionWatcher,
  type VaultInstructionWatcherOptions,
} from './services/vault-instruction-watcher.js';
import { removeLegacyAnonymousView } from './services/vault-legacy-anonymous-view.js';
import { getSchedulerInstance } from './services/vault-maintenance-scheduler-instance.js';
import {
  init as initRepo,
  releaseObjectReader,
} from './services/vault-repo-storage.js';
import {
  installSparseFilters,
  PUBLISHED_SPARSE_FILTERS,
} from './services/vault-sparse-filter.js';

/**
 * Handle for a running vault-manager runtime. `stop()` tears everything down
 * in reverse startup order so the process (or a Vitest worker) can exit cleanly.
 */
export interface VaultManagerServer {
  stop(): Promise<void>;
}

export interface StartServerOptions {
  readonly watcher?: VaultInstructionWatcherOptions;
}

/**
 * Boots the full vault-manager runtime in the current process:
 * MongoDB connection, bare repo, instruction watcher, maintenance scheduler,
 * and the Ts.ED HTTP server.
 *
 * All configuration (MONGO_URI, VAULT_REPO_PATH, PORT) is read from the
 * environment — identical to production. The same function backs both the
 * production entrypoint (index.ts) and the in-process integration-test setup,
 * so tests exercise the real boot path without spawning a child process.
 */
export async function startServer(
  options: StartServerOptions = {},
): Promise<VaultManagerServer> {
  const mongoUri = process.env.MONGO_URI ?? 'mongodb://localhost:27017/growi';

  // Connects the global mongoose connection and verifies connectivity.
  await checkMongoConnection(mongoUri);

  // Bare repo path is derived from VAULT_REPO_PATH at first call.
  await initRepo();

  await removeLegacyAnonymousView();

  // The published partial-clone filter specs have to be present before the
  // first clone can name one, and re-anchored on every boot so a gc between
  // boots cannot leave a published object name unresolvable.
  await installSparseFilters(PUBLISHED_SPARSE_FILTERS);

  // The format judgment gates the placement instructions, so it is read before the drain applies any.
  await loadFormatState();
  await clearReportedRetry();

  const watcher = createVaultInstructionWatcher(options.watcher);
  await watcher.start();

  const scheduler = getSchedulerInstance();
  scheduler.start();

  // PORT is resolved by server.ts at module load (process.env.PORT || 3001).
  const platform = await PlatformExpress.bootstrap(Server);
  await platform.listen();

  return {
    async stop(): Promise<void> {
      // Reverse order: stop producing work, drain, close HTTP, close DB.
      scheduler.stop();
      await watcher.stop();
      await platform.stop();
      releaseObjectReader();
      await mongoose.disconnect();
    },
  };
}
