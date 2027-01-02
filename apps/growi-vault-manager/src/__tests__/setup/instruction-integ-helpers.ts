import fs from 'node:fs';
import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import git from 'isomorphic-git';
import mongoose from 'mongoose';

import { RevisionModel } from '../../models/revision.js';
import { VaultInstructionModel } from '../../models/vault-instruction.js';
import { VaultSyncStateModel } from '../../models/vault-sync-state.js';
import { loadFormatState } from '../../services/vault-format-gate.js';
import {
  createVaultInstructionWatcher,
  type VaultInstructionWatcher,
  type VaultInstructionWatcherOptions,
} from '../../services/vault-instruction-watcher.js';
import { getRepoPath, readRef } from '../../services/vault-repo-storage.js';

/**
 * Helpers shared by the integration tests that issue instructions and check
 * what reached the bare repository. Not a setupFile, so the models imported
 * here load after a test file's vi.mock calls.
 */

export type Sleep = NonNullable<VaultInstructionWatcherOptions['sleep']>;

export const WAIT_TIMEOUT_MS = 3_000;

// A macrotask, so a retry loop that never ends fails its test instead of starving the event loop.
export const noWait: Sleep = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

export type Deferred = {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
};

export function deferred(): Deferred {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Resolves once `condition` holds; fails after WAIT_TIMEOUT_MS naming what it waited for. */
export async function waitUntil(
  condition: () => boolean | Promise<boolean>,
  what: string,
): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  // biome-ignore lint/performance/noAwaitInLoops: polling observable state
  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error(
        `timed out after ${WAIT_TIMEOUT_MS} ms waiting for ${what}`,
      );
    }
    await delay(25);
  }
}

export async function withinTimeout<T>(
  promise: Promise<T>,
  what: string,
  timeoutMs: number = WAIT_TIMEOUT_MS,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} did not finish within ${timeoutMs} ms`)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function uniqueNamespace(label: string): string {
  return `ns-${label}-${new mongoose.Types.ObjectId().toHexString()}`;
}

export type RevisionFixtures = {
  /** Inserts a revision whose body is the prefix + label, and returns its id. */
  readonly insertRevision: (label: string) => Promise<string>;
  readonly deleteOwnRevisions: () => Promise<void>;
};

/** `bodyPrefix` marks one file's revisions, so its cleanup leaves other files' data alone. */
export function revisionFixtures(bodyPrefix: string): RevisionFixtures {
  return {
    async insertRevision(label) {
      const _id = new mongoose.Types.ObjectId();
      await RevisionModel.collection.insertOne({
        _id,
        body: `${bodyPrefix}${label}`,
      });
      return _id.toHexString();
    },
    async deleteOwnRevisions() {
      await RevisionModel.collection.deleteMany({
        body: { $regex: `^${bodyPrefix}` },
      });
    },
  };
}

export async function issueInstruction(
  op: string,
  payload: Record<string, unknown>,
): Promise<mongoose.Types.ObjectId> {
  const _id = new mongoose.Types.ObjectId();
  await VaultInstructionModel.collection.insertOne({
    _id,
    op,
    payload,
    issuedAt: new Date(),
    processedAt: null,
    abandonedAt: null,
    attempts: 0,
    lastError: null,
  });
  return _id;
}

export function issuePlacePages(
  pageIds: readonly string[],
): Promise<mongoose.Types.ObjectId> {
  return issueInstruction('place-pages', { pageIds });
}

/** Records the current content format, so place-pages instructions place pages instead of waiting for a rebuild. */
export async function markFormatCurrent(): Promise<void> {
  await VaultSyncStateModel.updateOne(
    { _id: 'singleton' },
    { $set: { contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION } },
    { upsert: true },
  );
  await loadFormatState();
}

export function findInstruction(
  id: mongoose.Types.ObjectId,
): Promise<Record<string, unknown> | null> {
  return VaultInstructionModel.collection.findOne({ _id: id });
}

/** Resolves with the document once the instruction is processed or abandoned. */
export async function waitUntilSettled(
  id: mongoose.Types.ObjectId,
): Promise<Record<string, unknown>> {
  let doc: Record<string, unknown> | null = null;
  await waitUntil(async () => {
    doc = await findInstruction(id);
    return doc?.processedAt != null || doc?.abandonedAt != null;
  }, `instruction ${id.toHexString()} to be processed or abandoned`);
  if (doc == null) {
    throw new Error(`instruction ${id.toHexString()} disappeared`);
  }
  return doc;
}

/** Returns the file's content at the namespace HEAD, or null when absent. */
export async function readFileAtHead(
  namespace: string,
  filepath: string,
): Promise<string | null> {
  const head = await readRef(`refs/namespaces/${namespace}/refs/heads/main`);
  if (head == null) {
    return null;
  }
  try {
    const { blob } = await git.readBlob({
      fs,
      gitdir: getRepoPath(),
      oid: head,
      filepath,
    });
    return Buffer.from(blob).toString('utf8');
  } catch {
    return null;
  }
}

export async function runWatcher(
  options: VaultInstructionWatcherOptions,
  scenario: (watcher: VaultInstructionWatcher) => Promise<void>,
): Promise<void> {
  const watcher = createVaultInstructionWatcher(options);
  await watcher.start();
  try {
    await scenario(watcher);
  } finally {
    await watcher.stop();
  }
}
