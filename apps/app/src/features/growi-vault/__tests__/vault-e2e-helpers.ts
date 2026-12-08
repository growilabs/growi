import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { PageGrant } from '@growi/core';
import mongoose from 'mongoose';
import { expect, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { VaultInstruction } from '~/features/growi-vault/server/models/vault-instruction';
import { VaultSyncState } from '~/features/growi-vault/server/models/vault-sync-state';
import { PageActionStage, PageActionType } from '~/interfaces/page-operation';
import type { PageUpdateManyEventExtras } from '~/server/events/page';
import PageOperation from '~/server/models/page-operation';

import {
  createRenameGate,
  RENAME_STUCK_GRACE_MS,
} from '../server/services/rename-gate';
import { createDriftDetector } from '../server/services/resilience/drift-detector';
import {
  createVaultDescendantsRenameHandler,
  type RenamedDescendant,
} from '../server/services/vault-descendants-rename-handler';
import {
  COALESCE_WINDOW_MS,
  type VaultDispatcher,
} from '../server/services/vault-dispatcher';
import { vaultNamespaceMapper } from '../server/services/vault-namespace-mapper';
import {
  createVaultPageUpdateHandler,
  readStoredGrantState,
} from '../server/services/vault-page-update-handler';
import { createVaultRenameFinishedHandler } from '../server/services/vault-rename-finished-handler';
import { VAULT_E2E_CONFIG } from './fixture-contract';

const execFileAsync = promisify(execFile);

export function db(): import('mongodb').Db {
  const conn = mongoose.connection.db;
  if (conn == null) {
    throw new Error(
      'mongoose connection not established. The vault E2E setup must run before these tests.',
    );
  }
  return conn;
}

/** Clone with the PAT as URL credentials; git sends them after the gateway's 401 challenge. */
export async function cloneAuthenticated(pat: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'growi-vault-clone-'));
  const url = new URL(`${VAULT_E2E_CONFIG.baseUrl}/vault.git`);
  url.username = 'x';
  url.password = pat;
  await execFileAsync('git', ['clone', url.toString(), dir], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return dir;
}

export async function listFiles(repoDir: string): Promise<string[]> {
  const { stdout } = await execFileAsync('git', ['-C', repoDir, 'ls-files']);
  return stdout.trim().split('\n').filter(Boolean);
}

/**
 * Wait until vault-manager has drained the outbox (no unprocessed
 * vault_instructions remain). The apps/app dispatcher only WRITES the
 * instructions; vault-manager applies them asynchronously via its change
 * stream, so the cloned tree only reflects them after the outbox is empty.
 */
export async function waitForInstructionsDrained(
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let pending = -1;
  while (Date.now() < deadline) {
    // biome-ignore lint/performance/noAwaitInLoops: poll-and-back-off pattern
    pending = await db()
      .collection('vault_instructions')
      .countDocuments({ processedAt: null });
    if (pending === 0) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(
    `vault-manager did not drain vault_instructions within ${timeoutMs}ms (${pending} still pending)`,
  );
}

// ---------------------------------------------------------------------------
// Grant changes around a rename: PageService's events replayed against the
// real vault-manager, with the 'update' subscriber the app wires.
//
// The dispatcher is a parameter: with `isolate: false` this module stays
// cached across test files, while the vault E2E setup module, and the handle
// it holds, is loaded again for each file.
// ---------------------------------------------------------------------------

export type SeededPage = RenamedDescendant & {
  readonly _id: mongoose.Types.ObjectId;
  readonly revision: mongoose.Types.ObjectId;
  readonly body: string;
};

export type Rename = { readonly fromPath: string; readonly toPath: string };

export const movedTo = ({ fromPath, toPath }: Rename, path: string): string =>
  `${toPath}${path.slice(fromPath.length)}`;

/** Files under root in the clone of a user who can read only public pages. */
export const memberTree = async (
  root: string,
): Promise<Record<string, string>> => {
  const dir = await cloneAuthenticated(VAULT_E2E_CONFIG.member.pat);
  try {
    const files = (await listFiles(dir)).filter((f) =>
      f.startsWith(`${root.slice(1)}/`),
    );
    const bodies = await Promise.all(
      files.map((f) => readFile(join(dir, f), 'utf-8')),
    );
    return Object.fromEntries(files.map((f, i) => [f, bodies[i]]));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** The files in the member's clone that hold the page's body. */
export const memberFilesOf = async (
  root: string,
  page: SeededPage,
): Promise<string[]> =>
  Object.entries(await memberTree(root))
    .filter(([, body]) => body === page.body)
    .map(([f]) => f);

/** Waits until a write the dispatcher buffered is written, then applied. */
export const waitUntilApplied = async (filter: object): Promise<void> => {
  await vi.waitFor(
    async () => {
      expect(
        await db().collection('vault_instructions').countDocuments(filter),
      ).toBeGreaterThan(0);
    },
    // The dispatcher writes a buffered upsert only after COALESCE_WINDOW_MS.
    { timeout: COALESCE_WINDOW_MS + 1000, interval: 100 },
  );
  await waitForInstructionsDrained(30_000);
};

const PUBLIC_GRANT = {
  grant: PageGrant.GRANT_PUBLIC,
  grantedGroups: [],
  grantedUsers: [],
};

/** Saves public pages and waits until the Vault has them. */
export const seedPublicPages = async (
  dispatcher: VaultDispatcher,
  paths: readonly string[],
): Promise<SeededPage[]> => {
  const pages = paths.map((path) => ({
    _id: new mongoose.Types.ObjectId(),
    revision: new mongoose.Types.ObjectId(),
    path,
    body: `# ${path}\n`,
    ...PUBLIC_GRANT,
  }));
  await db()
    .collection('revisions')
    .insertMany(
      pages.map((p) => ({ _id: p.revision, body: p.body, pageId: p._id })),
    );
  await db()
    .collection('pages')
    .insertMany(
      pages.map(({ body: _body, ...page }) => ({
        ...page,
        status: 'published',
        updatedAt: new Date(),
      })),
    );
  await Promise.all(
    pages.map((page) =>
      dispatcher.onPageChanged({
        type: 'update',
        page,
        revisionId: page.revision.toString(),
      }),
    ),
  );
  const lastPageId = pages[pages.length - 1]._id.toString();
  await waitUntilApplied({
    $or: [
      { 'payload.pageId': lastPageId },
      { 'payload.entries.pageId': lastPageId },
    ],
  });
  return pages;
};

/** The pages as PageService's cursor reads them before it moves a batch. */
export const readPages = async (
  pages: readonly SeededPage[],
): Promise<RenamedDescendant[]> => {
  const docs = await db()
    .collection('pages')
    .find({ _id: { $in: pages.map((p) => p._id) } })
    .toArray();
  return docs.map((doc) => ({
    _id: doc._id,
    path: doc.path,
    grant: doc.grant,
    grantedGroups: doc.grantedGroups,
    grantedUsers: doc.grantedUsers,
    revision: doc.revision,
  }));
};

/** Moves the pages read earlier in the DB, as PageService's batch update does. */
export const movePagesInDb = async (
  readBeforeTheMove: readonly RenamedDescendant[],
  extras: PageUpdateManyEventExtras,
): Promise<void> => {
  const rename = {
    fromPath: extras.oldPagePathPrefix,
    toPath: extras.newPagePathPrefix,
  };
  await db()
    .collection('pages')
    .bulkWrite(
      readBeforeTheMove.map((page) => ({
        updateOne: {
          filter: { _id: page._id },
          update: { $set: { path: movedTo(rename, page.path) } },
        },
      })),
    );
};

/** Hands the pages read before the move to the 'updateMany' subscriber. */
export const announceMovedBatch = (
  dispatcher: VaultDispatcher,
  readBeforeTheMove: readonly RenamedDescendant[],
  extras: PageUpdateManyEventExtras,
): Promise<void> =>
  createVaultDescendantsRenameHandler(dispatcher, vaultNamespaceMapper)(
    readBeforeTheMove,
    extras,
  );

/** Moves the pages read earlier, then announces them, as PageService does. */
export const moveBatch = async (
  dispatcher: VaultDispatcher,
  readBeforeTheMove: readonly RenamedDescendant[],
  extras: PageUpdateManyEventExtras,
): Promise<void> => {
  await movePagesInDb(readBeforeTheMove, extras);
  await announceMovedBatch(dispatcher, readBeforeTheMove, extras);
};

const onlyMeForAdmin = () => ({
  grant: PageGrant.GRANT_OWNER,
  grantedGroups: [],
  grantedUsers: [new mongoose.Types.ObjectId(VAULT_E2E_CONFIG.admin.userId)],
});

/**
 * Saves the page as only-me for the admin, then hands the saved page and its
 * previous grant to the subscriber of PageService's 'update' event.
 */
export const changeGrantToOnlyMe = async (
  dispatcher: VaultDispatcher,
  page: SeededPage,
  pathInEvent: string,
): Promise<void> => {
  await db()
    .collection('pages')
    .updateOne(
      { _id: page._id },
      { $set: { ...onlyMeForAdmin(), updatedAt: new Date() } },
    );
  const handlePageUpdate = createVaultPageUpdateHandler(
    dispatcher,
    vaultNamespaceMapper,
    readStoredGrantState,
  );
  await handlePageUpdate(
    mock<Parameters<typeof handlePageUpdate>[0]>({
      _id: page._id,
      path: pathInEvent,
      status: 'published',
      revision: page.revision,
      ...onlyMeForAdmin(),
    }),
    {
      previousGrant: PageGrant.GRANT_PUBLIC,
      previousGrantedGroups: [],
      previousGrantedUsers: [],
    },
  );
};

/** The record of a v5 rename moving its descendants (`actionStage: Sub`). */
export const createRenameRecord = async (
  rename: Rename,
): Promise<mongoose.Types.ObjectId> =>
  (
    await PageOperation.create({
      actionType: PageActionType.Rename,
      actionStage: PageActionStage.Sub,
      fromPath: rename.fromPath,
      toPath: rename.toPath,
      page: { _id: new mongoose.Types.ObjectId(), path: rename.fromPath },
      user: { _id: new mongoose.Types.ObjectId() },
      unprocessableExpiryDate: new Date(Date.now() + 60_000),
    })
  )._id;

/** Makes the rename count as stopped. */
export const markStopped = async (
  renameId: mongoose.Types.ObjectId,
): Promise<void> => {
  await PageOperation.updateOne(
    { _id: renameId },
    {
      $set: {
        unprocessableExpiryDate: new Date(
          Date.now() - RENAME_STUCK_GRACE_MS - 60_000,
        ),
      },
    },
  );
};

/**
 * Deletes the record, then writes the pages it held as the renameFinished
 * subscriber does (PageService emits renameFinished only when it held some).
 */
export const finishRename = async (
  dispatcher: VaultDispatcher,
  renameId: mongoose.Types.ObjectId,
  rename: Rename,
): Promise<string[]> => {
  const finished = await PageOperation.findByIdAndDelete(renameId).lean();
  const changedPageIds = (finished?.changedPageIds ?? []).map((id) =>
    id.toString(),
  );
  if (changedPageIds.length > 0) {
    await createVaultRenameFinishedHandler(dispatcher)({
      ...rename,
      changedPageIds,
    });
  }
  return changedPageIds;
};

/** One tick of the drift detector, applied by vault-manager. */
export const runDriftSweep = async (): Promise<void> => {
  await createDriftDetector({
    vaultSyncState: VaultSyncState,
    vaultInstruction: VaultInstruction,
    pageModel: mongoose.model('Page'),
    namespaceMapper: vaultNamespaceMapper,
    renameGate: createRenameGate(),
    maxPagesPerTick: 10_000,
    intervalMs: 3_600_000,
  })._tick();
  await waitForInstructionsDrained(30_000);
};
