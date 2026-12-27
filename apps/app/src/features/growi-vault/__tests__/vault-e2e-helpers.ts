import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { type IGrantedGroup, type IUserHasId, PageGrant } from '@growi/core';
import { escapeStringForMongoRegex } from '@growi/core/dist/utils';
import mongoose, { type HydratedDocument } from 'mongoose';
import { expect, vi } from 'vitest';

import type { PageDocument, PageModel } from '~/server/models/page';

import { getVaultE2eHandle } from '../../../../test/setup/vault-e2e';
import { VaultReconcileRun } from '../server/models/vault-reconcile-run';
import { VAULT_E2E_CONFIG } from './fixture-contract';

const execFileAsync = promisify(execFile);

/** How long one operation may take to reach every clone. */
const PLACED_TIMEOUT_MS = 30_000;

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

/** The file a page at this (lower-case, plain) path is cloned as. */
export const mappedFile = (path: string): string => `${path.slice(1)}.md`;

/**
 * Clones as the reader and returns the files of the page at `root` and under
 * it, with their contents. Removes the clone afterwards.
 */
export async function cloneTree(
  pat: string,
  root: string,
): Promise<Record<string, string>> {
  const dir = await cloneAuthenticated(pat);
  try {
    const files = (await listFiles(dir)).filter(
      (f) => f === mappedFile(root) || f.startsWith(`${root.slice(1)}/`),
    );
    const bodies = await Promise.all(
      files.map((f) => readFile(join(dir, f), 'utf-8')),
    );
    return Object.fromEntries(files.map((f, i) => [f, bodies[i]]));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export const adminTree = (root: string): Promise<Record<string, string>> =>
  cloneTree(VAULT_E2E_CONFIG.admin.pat, root);

/** The clone of a user who reads only public pages and their own. */
export const memberTree = (root: string): Promise<Record<string, string>> =>
  cloneTree(VAULT_E2E_CONFIG.member.pat, root);

// ---------------------------------------------------------------------------
// Waiting for vault-manager
// ---------------------------------------------------------------------------

/**
 * Runs `operation`, then waits until vault-manager has processed a
 * place-pages instruction for every page id issued since it started.
 *
 * The notifier writes without waiting, so an empty outbox right after the
 * operation says nothing; the wait is on the instructions issued since.
 */
export async function runAndWaitUntilPlaced<T>(
  operation: () => Promise<T>,
  pageIds: readonly string[],
): Promise<T> {
  const since = new Date();
  const result = await operation();
  await waitUntilPlacedSince(since, pageIds);
  return result;
}

export async function waitUntilPlacedSince(
  since: Date,
  pageIds: readonly string[],
): Promise<void> {
  await vi.waitFor(
    async () => {
      const issued = await db()
        .collection('vault_instructions')
        .find({
          op: 'place-pages',
          issuedAt: { $gte: since },
          'payload.pageIds': { $in: [...pageIds] },
        })
        .toArray();
      const abandoned = issued.find((doc) => doc.abandonedAt != null);
      if (abandoned != null) {
        throw new Error(
          `vault-manager abandoned a place-pages instruction: ${abandoned.lastError}`,
        );
      }
      const placed = new Set(
        issued
          .filter((doc) => doc.processedAt != null)
          .flatMap((doc) => doc.payload.pageIds as string[]),
      );
      expect(
        pageIds.filter((id) => !placed.has(id)),
        'page ids not placed yet',
      ).toEqual([]);
    },
    { timeout: PLACED_TIMEOUT_MS, interval: 100 },
  );
}

/**
 * Waits until the reconcile of the subtree at `subtreePath`, issued since
 * `since`, has run to the end in vault-manager.
 */
export async function waitUntilSubtreeReconciledSince(
  since: Date,
  subtreePath: string,
): Promise<void> {
  await vi.waitFor(
    async () => {
      const [instruction] = await db()
        .collection('vault_instructions')
        .find({
          op: 'reconcile',
          issuedAt: { $gte: since },
          'payload.scope.kind': 'subtree',
          'payload.scope.pagePath': subtreePath,
        })
        .toArray();
      expect(
        instruction,
        `no subtree reconcile of ${subtreePath} issued yet`,
      ).toBeDefined();
      const runId: string = instruction.payload.runId;
      const run = await VaultReconcileRun.findByRunId(runId);
      if (run?.status === 'failed') {
        throw new Error(
          `the subtree reconcile ${runId} failed: ${JSON.stringify(run.failure)}`,
        );
      }
      expect(run?.status, `reconcile run ${runId}`).toBe('done');
    },
    { timeout: PLACED_TIMEOUT_MS, interval: 100 },
  );
}

/**
 * Waits until no page operation (rename, recursive delete, revert, duplicate)
 * runs under `path`: PageService returns from them before their background
 * part ends.
 */
export async function waitUntilPageOperationsEnd(path: string): Promise<void> {
  const under = new RegExp(`^${escapeStringForMongoRegex(path)}(/|$)`);
  await vi.waitFor(
    async () => {
      const running = await db()
        .collection('pageoperations')
        .find({ $or: [{ fromPath: under }, { toPath: under }] })
        .toArray();
      expect(
        running.map((op) => `${op.actionType} ${op.fromPath}`),
        'page operations still running',
      ).toEqual([]);
    },
    { timeout: PLACED_TIMEOUT_MS, interval: 100 },
  );
}

// ---------------------------------------------------------------------------
// Pages through the real PageService
// ---------------------------------------------------------------------------

export type Page = HydratedDocument<PageDocument>;

export const pageModel = (): PageModel =>
  mongoose.model<PageDocument, PageModel>('Page');

export const findPage = (id: Page['_id']): Promise<Page> =>
  pageModel().findById(id).orFail().exec();

export const idOf = (page: { _id: { toString(): string } }): string =>
  page._id.toString();

export const bodyOf = (path: string): string => `# ${path}\n`;

export function findUser(userId: string): Promise<IUserHasId> {
  return mongoose
    .model<IUserHasId>('User')
    .findById(userId)
    .orFail()
    .lean<IUserHasId>()
    .exec();
}

export type PageGrantInput =
  | { readonly grant: typeof PageGrant.GRANT_PUBLIC }
  | { readonly grant: typeof PageGrant.GRANT_OWNER }
  | {
      readonly grant: typeof PageGrant.GRANT_USER_GROUP;
      readonly grantUserGroupIds: IGrantedGroup[];
    };

/** Creates the pages one by one, as users would, and waits until vault-manager placed them. */
export async function createPages(
  paths: readonly string[],
  user: IUserHasId,
  grant: PageGrantInput = { grant: PageGrant.GRANT_PUBLIC },
): Promise<Page[]> {
  const { crowi } = getVaultE2eHandle();
  const since = new Date();
  const pages: Page[] = [];
  for (const [i, path] of paths.entries()) {
    // biome-ignore lint/performance/noAwaitInLoops: an ancestor must exist before its descendants
    pages.push(await crowi.pageService.create(path, bodyOf(path), user, grant));
    // PageService refuses to create under a page whose creation is still running.
    if (paths.slice(i + 1).some((later) => later.startsWith(`${path}/`))) {
      await waitUntilPageOperationsEnd(path);
    }
  }
  await waitUntilPlacedSince(since, pages.map(idOf));
  return pages;
}

/** Changes a page's grant (and body) the way the editor's save does. */
export async function saveWithGrant(
  page: Page,
  user: IUserHasId,
  grant: PageGrantInput,
  body: string | null = null,
): Promise<Page> {
  const { crowi } = getVaultE2eHandle();
  const current = await findPage(page._id);
  const previousBody = await currentBody(current);
  const userRelatedGrantUserGroupIds =
    grant.grant === PageGrant.GRANT_USER_GROUP
      ? grant.grantUserGroupIds
      : undefined;
  return crowi.pageService.updatePage(
    current,
    body ?? previousBody,
    previousBody,
    user,
    { grant: grant.grant, userRelatedGrantUserGroupIds },
  );
}

async function currentBody(page: Page): Promise<string> {
  const revision = await db()
    .collection('revisions')
    .findOne({ _id: page.revision });
  return revision?.body ?? '';
}

/** Switches PageService between its v5 (page tree) and v4 processes. */
export async function setV5Compatible(enabled: boolean): Promise<void> {
  const { configManager } = await import('~/server/service/config-manager');
  await configManager.updateConfig('app:isV5Compatible', enabled);
}

/** What the activity middleware hands PageService for a request. */
export const ACTIVITY_PARAMETERS = {
  ip: '127.0.0.1',
  endpoint: '/vault-e2e',
} as const;

/**
 * Runs a PageService operation on the pages under `root` and waits until its
 * background part ended and vault-manager applied what it announced: the
 * place-pages of `placed` and, for a subtree written in bulk, the reconcile
 * of `reconciledSubtree`.
 */
export async function operateAndWait<T>(
  operation: () => Promise<T>,
  expected: {
    readonly root: string;
    readonly placed?: readonly string[];
    readonly reconciledSubtree?: string;
  },
): Promise<T> {
  const since = new Date();
  const result = await operation();
  await waitUntilPageOperationsEnd(expected.root);
  if (expected.placed != null) {
    await waitUntilPlacedSince(since, expected.placed);
  }
  if (expected.reconciledSubtree != null) {
    await waitUntilSubtreeReconciledSince(since, expected.reconciledSubtree);
  }
  return result;
}

/** Renames as the rename API does, re-reading the page first. */
export async function renamePage(
  page: { readonly _id: Page['_id'] },
  newPath: string,
  user: IUserHasId,
): Promise<void> {
  const { crowi } = getVaultE2eHandle();
  await crowi.pageService.renamePage(
    await findPage(page._id),
    newPath,
    user,
    { createRedirectPage: false, updateMetadata: true, isRecursively: true },
    ACTIVITY_PARAMETERS,
  );
}
