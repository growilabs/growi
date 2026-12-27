/**
 * vitest setupFile entry for the vault E2E project.
 *
 * Provisions the fixture once per test file (afterAll tears it down). The
 * vitest workspace wires this in for the `app-integration-vault` project
 * only; other projects don't pay the provisioning cost.
 *
 * The provisioning sequence:
 *  1. Wait for the shared mongo setup to leave us with an active mongoose
 *     connection, and drop its database.
 *  2. Spawn vault-manager on an ephemeral port with a fresh internal secret.
 *  3. Expose the endpoint+secret via env vars and seed the configs BEFORE
 *     Crowi loads them — these two configs are read with ConfigSource.env (no
 *     DB fallback) by design, since they are security-sensitive.
 *  4. Build a real Crowi (models + PageService) and seed users/PATs/pages
 *     through it.
 *  5. Mount the vault gateway router on a local Express server (ephemeral
 *     port), and the admin router without its login checks.
 *  6. Start the page notifier on Crowi's page events, so PageService
 *     operations reach vault-manager as they do in the app.
 *  7. Run the bootstrapper (a rebuild by vault-manager) and wait for it and
 *     the outbox to finish so the namespace tree is materialised before tests run.
 *  8. Set `VAULT_E2E_*` env vars consumed by fixture-contract.ts.
 *  9. afterAll: kill vault-manager, close Express, clear MONGO_URI so the next
 *     test file in the singleFork pool gets a fresh memory-server.
 *
 * Any failure during provisioning fails the beforeAll — there is no silent
 * skip. If the fixture can't come up, the contracts below it cannot be trusted.
 */

import crypto from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { VaultInstruction } from '@growi/core/dist/interfaces/vault';
import express from 'express';
import mongoose from 'mongoose';
import { afterAll, beforeAll, vi } from 'vitest';

import { createVaultAdminRouter } from '~/features/growi-vault/server/routes/vault-admin';
import { createVaultGatewayRouter } from '~/features/growi-vault/server/routes/vault-gateway';
import type { VaultBootstrapper } from '~/features/growi-vault/server/services/vault-bootstrapper';
import type Crowi from '~/server/crowi';
import type { PrismaClient } from '~/utils/prisma';

import { getInstance } from '../crowi';
import { getTestDbConfig } from '../mongo/test-db-config';
import { seedVaultE2eConfigs, seedVaultE2eFixture } from './seed';
import {
  spawnVaultManager,
  type VaultManagerHandle,
} from './spawn-vault-manager';

// PageService writes revisions and redirects through Prisma. Bind it to the
// database mongoose and vault-manager use; every test file gets a new memory
// server, so a client made for an earlier one is replaced.
vi.mock('~/utils/prisma', async (importOriginal) => {
  const mod = await importOriginal<typeof import('~/utils/prisma')>();
  const { getTestDbConfig: dbConfig } = await import('../mongo/test-db-config');
  let current: { uri: string | undefined; client: PrismaClient } | undefined;
  return {
    ...mod,
    get prisma() {
      const uri = dbConfig().mongoUri ?? undefined;
      if (current == null || current.uri !== uri) {
        void current?.client.$disconnect();
        current = { uri, client: mod.createPrisma(uri) };
      }
      return current.client;
    },
  };
});

// ---------------------------------------------------------------------------
// Service handles
// ---------------------------------------------------------------------------

export interface VaultE2eHandle {
  /** The Crowi whose PageService the tests drive; its page events reach vault-manager. */
  readonly crowi: Crowi;
  readonly bootstrapper: VaultBootstrapper;
  /**
   * Holds every instruction the page notifier writes until the returned
   * release is called, then writes them in the order they were issued. Lets a
   * test change the DB after an operation and before vault-manager applies it.
   */
  holdInstructionWrites(): () => Promise<void>;
  /** Stops vault-manager, keeping its repositories for startVaultManager. */
  stopVaultManager(): Promise<void>;
  /** Starts vault-manager again on the repositories it had, as a restart or an upgrade does. */
  startVaultManager(): Promise<void>;
}

// Kept on globalThis, not in a module variable: with isolate=false this
// setup file is evaluated again for every test file, while a helper module
// imported by an earlier file keeps its binding to the first evaluation.
declare global {
  var vaultE2eHandle: VaultE2eHandle | undefined;
}
const handleSlot = globalThis;

export function getVaultE2eHandle(): VaultE2eHandle {
  const handle = handleSlot.vaultE2eHandle;
  if (handle == null) {
    throw new Error(
      'vault E2E handle not initialised. The vault E2E provisioning must run before this is called.',
    );
  }
  return handle;
}

// ---------------------------------------------------------------------------
// Wait helpers
// ---------------------------------------------------------------------------

async function waitForBootstrapDone(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastState = '';
  while (Date.now() < deadline) {
    // biome-ignore lint: poll-and-back-off pattern
    const doc = await mongoose.connection.db
      .collection('vault_sync_state')
      .findOne({ _id: 'singleton' as unknown as never });
    lastState = (doc?.bootstrapState as string | undefined) ?? '';
    if (lastState === 'done') return;
    if (lastState === 'failed') {
      throw new Error(
        `vault E2E: bootstrap reached state=failed (lastError=${doc?.bootstrapLastError ?? '?'})`,
      );
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(
    `vault E2E: bootstrap did not reach 'done' within ${timeoutMs}ms (last state: ${lastState})`,
  );
}

/**
 * The bootstrap is 'done' once vault-manager's rebuild run is done, but
 * vault-manager marks the rebuild instruction processed only afterwards; wait
 * for the outbox to drain so no test sees it still pending.
 */
async function waitForInstructionsDrained(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let pending = -1;
  while (Date.now() < deadline) {
    // biome-ignore lint: poll-and-back-off pattern
    pending = await mongoose.connection.db
      .collection('vault_instructions')
      .countDocuments({ processedAt: null });
    if (pending === 0) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(
    `vault E2E: vault-manager did not drain vault_instructions within ${timeoutMs}ms (${pending} still pending)`,
  );
}

// ---------------------------------------------------------------------------
// Instruction hold
// ---------------------------------------------------------------------------

type HeldWrite = {
  readonly instruction: VaultInstruction;
  readonly settle: (written: Promise<boolean>) => void;
};

const createHoldableWriter = (
  write: (instruction: VaultInstruction) => Promise<boolean>,
): {
  write: (instruction: VaultInstruction) => Promise<boolean>;
  hold: () => () => Promise<void>;
} => {
  let held: HeldWrite[] | undefined;
  return {
    write: (instruction) => {
      const queue = held;
      if (queue == null) return write(instruction);
      return new Promise((settle) => {
        queue.push({ instruction, settle });
      });
    },
    hold: () => {
      const queue: HeldWrite[] = [];
      held = queue;
      return async () => {
        held = undefined;
        for (const { instruction, settle } of queue) {
          const written = write(instruction);
          settle(written);
          // biome-ignore lint/performance/noAwaitInLoops: written in the order they were issued
          await written;
        }
      };
    },
  };
};

// ---------------------------------------------------------------------------
// Provisioning
// ---------------------------------------------------------------------------

let teardown: (() => Promise<void>) | undefined;

async function provisionVaultE2eFixture(): Promise<void> {
  if (process.env.VAULT_E2E_FIXTURE_READY === '1') return;

  if (mongoose.connection.readyState !== 1) {
    throw new Error(
      'vault E2E provisioning requires an active mongoose connection. ' +
        'Ensure ./test/setup/mongo/index.ts has run before this setup file.',
    );
  }
  // Re-derive the worker-suffixed URI from getTestDbConfig() so vault-manager
  // opens its change stream on the same per-worker DB mongoose is connected
  // to (growi_test_<workerId>), without mutating process.env.MONGO_URI to
  // do it. getTestDbConfig() returns null only when no MONGO_URI is set at
  // all — the MongoMemoryServer branch in mongo/index.ts sets MONGO_URI on
  // its uri, so this is null only if the mongo setup did not run.
  const { mongoUri } = getTestDbConfig();
  if (mongoUri == null || mongoUri === '') {
    throw new Error('MONGO_URI must be exported by the mongo setup');
  }

  // Drop the DB before anything connects so vault-manager opens its change
  // stream on a clean collection set. When CI uses a shared external MongoDB,
  // residual `pages` / `vault_instructions` / `vault_sync_state` documents
  // from prior runs make the rebuild walk every stale page and leave old
  // instructions pending, blowing past the drain timeout. The vault E2E
  // project doesn't run migrate-mongo, so a full drop is safe.
  await mongoose.connection.dropDatabase();

  const internalSecret = crypto.randomBytes(32).toString('hex');

  let vm: VaultManagerHandle = await spawnVaultManager({
    mongoUri,
    internalSecret,
  });
  let vmRunning = true;

  // `app:vaultManagerEndpoint` / `app:vaultManagerInternalSecret` are read
  // with ConfigSource.env (no DB fallback) — security-sensitive values that
  // must never be stored in the database. Pin them in env BEFORE loadConfigs.
  process.env.VAULT_MANAGER_ENDPOINT = vm.endpoint;
  process.env.VAULT_MANAGER_INTERNAL_SECRET = internalSecret;
  // `app:vaultEnabled` is env-only as well; the gateway answers 404 without it.
  process.env.VAULT_ENABLED = 'true';

  await seedVaultE2eConfigs(vm.endpoint, internalSecret);
  // The Crowi instance outlives this file (isolate=false), so its configs are
  // reloaded for this file's database and vault-manager.
  const crowi = await getInstance();
  const { configManager } = await import('~/server/service/config-manager');
  await configManager.loadConfigs();

  const seed = await seedVaultE2eFixture(crowi);

  // Mount the gateway router on an ephemeral local port.
  const app = express();
  app.use('/vault.git', createVaultGatewayRouter({}));
  const server: Server = await new Promise((resolve, reject) => {
    const s = createServer(app);
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  // Build service handles before bootstrap so tests can read them safely.
  const { createVaultBootstrapper } = await import(
    '~/features/growi-vault/server/services/vault-bootstrapper'
  );
  const { createVaultPageNotifier } = await import(
    '~/features/growi-vault/server/services/vault-page-notifier'
  );
  const { writeInstruction } = await import(
    '~/features/growi-vault/server/services/vault-instruction-writer'
  );
  const bootstrapper = createVaultBootstrapper();
  // The admin routes without their login and admin checks, which need a
  // session; the tests read what the admin screen is given.
  app.use('/vault-admin', createVaultAdminRouter({ bootstrapper }));
  const writer = createHoldableWriter(writeInstruction);
  const notifier = createVaultPageNotifier({
    pageEvent: crowi.events.page,
    writeInstruction: writer.write,
  });
  notifier.start();
  handleSlot.vaultE2eHandle = {
    crowi,
    bootstrapper,
    holdInstructionWrites: writer.hold,
    async stopVaultManager() {
      await vm.kill();
      vmRunning = false;
    },
    async startVaultManager() {
      vm = await spawnVaultManager({
        mongoUri,
        internalSecret,
        repoPath: vm.repoPath,
      });
      vmRunning = true;
      process.env.VAULT_MANAGER_ENDPOINT = vm.endpoint;
      await configManager.loadConfigs();
    },
  };

  // The bootstrap rebuilds the vault, which also records the content format
  // version that clone requires.
  await bootstrapper.wipeAndRebootstrap({ triggerSource: 'admin-force-wipe' });
  await waitForBootstrapDone(60_000);
  await waitForInstructionsDrained(30_000);

  process.env.VAULT_E2E_BASE_URL = baseUrl;
  process.env.VAULT_E2E_ADMIN_PAT = seed.admin.pat;
  process.env.VAULT_E2E_ADMIN_USER_ID = seed.admin.userId;
  process.env.VAULT_E2E_ADMIN_USERNAME = seed.admin.username;
  process.env.VAULT_E2E_MEMBER_PAT = seed.member.pat;
  process.env.VAULT_E2E_MEMBER_USER_ID = seed.member.userId;
  process.env.VAULT_E2E_MEMBER_USERNAME = seed.member.username;
  process.env.VAULT_E2E_FIXTURE_READY = '1';

  teardown = async (): Promise<void> => {
    notifier.stop();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    if (vmRunning) {
      await vm.kill();
    }
  };
}

// ---------------------------------------------------------------------------
// vitest hooks
// ---------------------------------------------------------------------------

beforeAll(
  async () => {
    await provisionVaultE2eFixture();
  },
  5 * 60 * 1000,
);

afterAll(async () => {
  if (teardown != null) {
    await teardown();
    teardown = undefined;
  }
  handleSlot.vaultE2eHandle = undefined;
  delete process.env.VAULT_E2E_FIXTURE_READY;
  // mongo/index.ts stops its memory server here too, but leaves MONGO_URI set.
  // With singleFork the next file would reuse it as an "external mongo" URI
  // and fail; clear it so the next file spawns a fresh memory server.
  delete process.env.MONGO_URI;
});
