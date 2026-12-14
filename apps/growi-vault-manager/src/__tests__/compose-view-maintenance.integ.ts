/**
 * Integration tests for compose-view caching and maintenance operations.
 *
 * These tests require a live docker-compose environment:
 *   - vault-manager service (apps/growi-vault-manager)
 *   - MongoDB instance with vault_user_views and vault_namespace_state collections
 *   - Shared filesystem volume (VAULT_REPO_PATH)
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 *
 * Test coverage:
 *  1. Cache hit: calling compose-view twice with identical sourceVersions returns
 *     the same commitOid without recomposing.
 *  2. Squash auto-trigger: after 1000+ commits the maintenance scheduler squashes
 *     the namespace history to depth=1.
 *  3. GC / clone concurrency: starting a clone while gc is running must not
 *     corrupt the clone output.
 *
 * Environment variables required:
 *   VAULT_MANAGER_BASE_URL        e.g. http://localhost:3001
 *   VAULT_MANAGER_INTERNAL_SECRET shared service secret
 *   MONGO_URL                     e.g. mongodb://localhost:27017/growi-vault-integ
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PageGrant } from '@growi/core';
import {
  VAULT_CLIENT_FORMAT_HEADER,
  VAULT_PLACEMENT_FORMAT_VERSION,
} from '@growi/core/dist/interfaces/vault';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { markFormatCurrent } from './setup/instruction-integ-helpers.js';

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const BASE_URL = process.env.VAULT_MANAGER_BASE_URL ?? 'http://localhost:3001';
const INTERNAL_SECRET =
  process.env.VAULT_MANAGER_INTERNAL_SECRET ?? 'test-secret-for-integration';
const AUTH_HEADER = `Bearer ${INTERNAL_SECRET}`;

/** The header apps/app attaches to authenticated requests (the guard refuses requests without it). */
const FORMAT_VERSION = String(VAULT_PLACEMENT_FORMAT_VERSION);

const MONGO_URL =
  process.env.MONGO_URL ?? 'mongodb://localhost:27017/growi-vault-integ';

// ---------------------------------------------------------------------------
// Lazy mongoose import
// ---------------------------------------------------------------------------

let mongoose: typeof import('mongoose') | null = null;

// Set only when THIS file opened the connection (standalone runs). When the
// in-process integ setup already connected mongoose, we reuse that connection
// and must not disconnect it — the setup owns its lifecycle.
let connectedHere = false;

async function connectMongo(): Promise<void> {
  mongoose = (await import('mongoose')).default as typeof import('mongoose');
  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(MONGO_URL);
    connectedHere = true;
  }
}

async function disconnectMongo(): Promise<void> {
  if (mongoose != null && connectedHere) {
    await mongoose.disconnect();
    connectedHere = false;
  }
  mongoose = null;
}

// ---------------------------------------------------------------------------
// Helper: call compose-view RPC
// ---------------------------------------------------------------------------

/** Composes the view of a reader in the given groups (and public, restricted and its own only-me pages). */
async function callComposeView(
  userId: string,
  groupIds: readonly string[],
): Promise<{ viewRef: string; commitOid: string }> {
  const res = await fetch(`${BASE_URL}/internal/compose-view`, {
    method: 'POST',
    headers: {
      Authorization: AUTH_HEADER,
      [VAULT_CLIENT_FORMAT_HEADER]: FORMAT_VERSION,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      reader: { userId, groupIds },
      expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`compose-view returned ${res.status}: ${body}`);
  }
  return res.json() as Promise<{ viewRef: string; commitOid: string }>;
}

// ---------------------------------------------------------------------------
// Helpers: seed pages and place them
// ---------------------------------------------------------------------------

function requireDb() {
  const db = mongoose?.connection.db;
  if (db == null) {
    throw new Error('Mongoose not connected');
  }
  return db;
}

function newObjectId(hex?: string) {
  if (mongoose == null) {
    throw new Error('Mongoose not connected');
  }
  return new mongoose.mongo.ObjectId(hex);
}

/** A fresh group, so each test writes a namespace no other test reads. */
function newGroup(): { gid: string; ns: string } {
  const gid = newObjectId().toHexString();
  return { gid, ns: `group-${gid}` };
}

/** The page and revision documents of a page granted to `gid`. */
function pageDocs(gid: string, pagePath: string, bodyText: string) {
  const revisionId = newObjectId();
  const pageId = newObjectId();
  return {
    revision: { _id: revisionId, body: bodyText },
    page: {
      _id: pageId,
      path: pagePath,
      grant: PageGrant.GRANT_USER_GROUP,
      grantedGroups: [{ item: newObjectId(gid), type: 'UserGroup' }],
      revision: revisionId,
      isEmpty: false,
      status: 'published',
    },
  };
}

/** Inserts a page granted to `gid` and its revision; returns the page id. */
async function seedPage(
  gid: string,
  pagePath: string,
  bodyText: string,
): Promise<string> {
  const db = requireDb();
  const { revision, page } = pageDocs(gid, pagePath, bodyText);
  await db.collection('revisions').insertOne(revision);
  await db.collection('pages').insertOne(page);
  return page._id.toHexString();
}

/**
 * Inserts an instruction and waits until it is processed or abandoned.
 */
async function insertInstructionAndSettle(
  op: string,
  payload: Record<string, unknown>,
): Promise<{ id: unknown; processed: boolean; lastError: string | null }> {
  const id = await insertInstruction(op, payload);
  const instructions = requireDb().collection('vault_instructions');

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    // biome-ignore lint/performance/noAwaitInLoops: polling loop — must check state sequentially with delay between attempts
    const doc = await instructions.findOne({ _id: id });
    if (doc?.processedAt != null || doc?.abandonedAt != null) {
      return {
        id,
        processed: doc.processedAt != null,
        lastError: (doc.lastError as string | null) ?? null,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Instruction ${String(id)} did not settle within 15 s`);
}

async function insertInstruction(
  op: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  const { insertedId } = await requireDb()
    .collection('vault_instructions')
    .insertOne({
      op,
      payload,
      issuedAt: new Date(),
      processedAt: null,
      abandonedAt: null,
      attempts: 0,
      lastError: null,
    });
  return insertedId;
}

/** Seeds a page granted to `gid` and waits until a place-pages instruction for it is processed. */
async function placePageAndWait(opts: {
  gid: string;
  pagePath: string;
  bodyText: string;
}): Promise<void> {
  const pageId = await seedPage(opts.gid, opts.pagePath, opts.bodyText);
  const settled = await insertInstructionAndSettle('place-pages', {
    pageIds: [pageId],
  });
  if (!settled.processed) {
    throw new Error(`Instruction abandoned: ${settled.lastError}`);
  }
}

// ---------------------------------------------------------------------------
// Helper: list the files in a namespace's HEAD tree
// ---------------------------------------------------------------------------

function requireRepoPath(): string {
  const repoPath = process.env.VAULT_REPO_PATH;
  if (repoPath == null) {
    throw new Error('VAULT_REPO_PATH is not set by the integ setup');
  }
  return repoPath;
}

async function listNamespaceFiles(namespace: string): Promise<string[]> {
  const { stdout } = await execFileAsync(
    'git',
    [
      '-C',
      requireRepoPath(),
      'ls-tree',
      '-r',
      '--name-only',
      `refs/namespaces/${namespace}/refs/heads/main`,
    ],
    { maxBuffer: 10 * 1024 * 1024 },
  );
  return stdout.trim().split('\n').filter(Boolean);
}

/** Places `count` new pages in the group's namespace, one instruction at a time. */
async function placeNewPages(gid: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    const label = newObjectId().toHexString();
    // biome-ignore lint/performance/noAwaitInLoops: instructions are applied one at a time
    await placePageAndWait({
      gid,
      pagePath: `/group-${gid}/page-${label}`,
      bodyText: `# ${label}`,
    });
  }
}

/**
 * Issues a place-pages instruction for one new page of the group, and waits
 * until the placement has been tried (its targets are recorded before the
 * namespace is written) and a failure is shown as the retry state. A failing
 * place-pages is retried until it succeeds, so it never settles by itself.
 */
async function placeNewPageExpectingRefusal(gid: string): Promise<unknown> {
  const db = requireDb();
  await db
    .collection('vault_sync_state')
    .updateOne({ _id: 'singleton' as never }, { $set: { applyRetry: null } });
  const pageId = await seedPage(gid, `/group-${gid}/refused`, '# refused');
  const issuedAt = new Date();
  const id = await insertInstruction('place-pages', { pageIds: [pageId] });

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    // biome-ignore lint/performance/noAwaitInLoops: polling loop — must check state sequentially with delay between attempts
    const state = await db
      .collection('vault_sync_state')
      .findOne({ _id: 'singleton' as never });
    const tried =
      (await db
        .collection<{ _id: string }>('vault_page_placements')
        .findOne({ _id: pageId })) != null;
    // A retry that started failing after this instruction was issued is this
    // instruction's own: one refused before it keeps its earlier `since` in
    // every later report (attempt 21, 41, ...).
    const since = state?.applyRetry?.since;
    if (tried && since instanceof Date && since >= issuedAt) {
      expect(state?.applyRetry.lastError).toMatch(/Rebuild Vault/);
      expect(
        await db.collection('vault_instructions').findOne({ _id: id }),
      ).toMatchObject({ processedAt: null, abandonedAt: null });
      return id;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Instruction ${String(id)} was not retried within 15 s`);
}

// ---------------------------------------------------------------------------
// Helpers: refs in the bare repository
// ---------------------------------------------------------------------------

const SPARSE_FILTER_REF = 'refs/vault/sparse-filters/exclude-user-pages';

function namespaceRef(namespace: string): string {
  return `refs/namespaces/${namespace}/refs/heads/main`;
}

function packedRefsExist(): boolean {
  return fs.existsSync(path.join(requireRepoPath(), 'packed-refs'));
}

/** Packs every ref the way a gc without gc.packRefs=false does. */
async function packAllRefs(): Promise<void> {
  await execFileAsync('git', [
    '-C',
    requireRepoPath(),
    'pack-refs',
    '--all',
    '--prune',
  ]);
}

/** Resolves a ref the way git does (loose file first, then packed-refs). */
async function resolveRef(ref: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', [
      '-C',
      requireRepoPath(),
      'rev-parse',
      '--verify',
      '--quiet',
      ref,
    ]);
    return stdout.trim();
  } catch {
    return null;
  }
}

function findInstruction(id: unknown): Promise<Record<string, unknown> | null> {
  return requireDb().collection('vault_instructions').findOne({ _id: id });
}

// ---------------------------------------------------------------------------
// Helper: trigger manual gc via the maintenance endpoint and wait for completion
// ---------------------------------------------------------------------------

async function triggerGcAndWait(): Promise<{
  looseObjectCountBefore: number;
  looseObjectCountAfter: number;
  elapsedMs: number;
}> {
  const res = await fetch(`${BASE_URL}/internal/maintenance/trigger-gc`, {
    method: 'POST',
    headers: { Authorization: AUTH_HEADER },
  });
  if (!res.ok) {
    throw new Error(`trigger-gc returned ${res.status}`);
  }
  return res.json() as Promise<{
    looseObjectCountBefore: number;
    looseObjectCountAfter: number;
    elapsedMs: number;
  }>;
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'Integration: compose-view caching and maintenance',
  () => {
    let tmpDir: string;

    beforeAll(async () => {
      // Warn if required environment variables are missing so CI operators can
      // diagnose why these tests are being skipped.
      const missing = [
        'VAULT_MANAGER_BASE_URL',
        'VAULT_MANAGER_INTERNAL_SECRET',
        'MONGO_URL',
      ].filter((v) => !process.env[v]);
      if (missing.length > 0) {
        process.stderr.write(
          `[SKIP] Missing env vars: ${missing.join(', ')}. Set RUN_VAULT_INTEG=true and required vars to run.\n`,
        );
      }

      await connectMongo();
      // Without the current content format, place-pages places nothing and compose-view refuses.
      await markFormatCurrent();
      tmpDir = await fs.promises.mkdtemp(
        path.join(os.tmpdir(), 'vault-maintenance-test-'),
      );
    });

    afterAll(async () => {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
      await disconnectMongo();
    });

    // -------------------------------------------------------------------------
    // Test 1: compose-view cache hit on identical sourceVersions
    // -------------------------------------------------------------------------

    it('calling compose-view twice with the same sourceVersions returns the same commitOid (cache hit)', {
      timeout: 30_000,
    }, async () => {
      // Use a dedicated namespace and user for this test to avoid cross-test
      // interference from namespace state mutations.
      const { gid } = newGroup();
      const cacheTestUserId = 'cafebabedeadbeef00000001';
      const groupIds = [gid];

      // --- First call: triggers full merge, creates view ref ---
      const first = await callComposeView(cacheTestUserId, groupIds);

      expect(first.viewRef).toBe(`user-${cacheTestUserId}-view`);
      expect(first.commitOid).toMatch(/^[0-9a-f]{40}$/);

      // --- Second call: same reader with no intermediate commits ---
      // Because the namespace has not received any new commits since the first call,
      // the sourceVersions are identical → cache hit → same commitOid returned.
      const second = await callComposeView(cacheTestUserId, groupIds);

      expect(second.viewRef).toBe(first.viewRef);
      expect(second.commitOid).toBe(first.commitOid);

      // Verify the vault_user_views document was NOT updated (composedAt unchanged).
      if (mongoose == null) {
        throw new Error('Mongoose not connected');
      }
      const db = mongoose.connection.db;
      if (db == null) {
        throw new Error('Mongoose connection db is null');
      }
      const viewDoc1 = await db
        .collection('vault_user_views')
        .findOne({ userId: cacheTestUserId });

      // Wait a short time, then call again — if composedAt didn't change it is truly a cache hit.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const third = await callComposeView(cacheTestUserId, groupIds);

      const viewDoc2 = await db
        .collection('vault_user_views')
        .findOne({ userId: cacheTestUserId });

      expect(third.commitOid).toBe(first.commitOid);

      // composedAt must be identical across all three calls (no recompose happened).
      expect(viewDoc1?.composedAt?.getTime()).toBe(
        viewDoc2?.composedAt?.getTime(),
      );
    });

    it('compose-view returns a fresh commitOid after the namespace receives a new commit (cache miss)', {
      timeout: 30_000,
    }, async () => {
      const { gid } = newGroup();
      const cacheTestUserId = 'cafebabedeadbeef00000002';
      const groupIds = [gid];

      // --- First compose ---
      const first = await callComposeView(cacheTestUserId, groupIds);
      const commitOidBeforeUpdate = first.commitOid;

      // --- Mutate the namespace: add a new page ---
      await placePageAndWait({
        gid,
        pagePath: '/cache-invalidation-test/new-page',
        bodyText: '# Cache Invalidation Test\nNew content.',
      });

      // --- Second compose: namespace state changed → cache miss → new commitOid ---
      const second = await callComposeView(cacheTestUserId, groupIds);

      expect(second.commitOid).not.toBe(commitOidBeforeUpdate);
      expect(second.commitOid).toMatch(/^[0-9a-f]{40}$/);
    });

    it('compose-view rejects a request without a user and creates neither a view ref nor a view record', async () => {
      const repoPath = process.env.VAULT_REPO_PATH;
      if (repoPath == null || !fs.existsSync(repoPath)) {
        throw new Error('VAULT_REPO_PATH is not a local directory');
      }
      const db = mongoose?.connection.db;
      if (db == null) {
        throw new Error('Mongoose connection db is not available');
      }
      const listNamespaceRefs = async (): Promise<string> => {
        const { stdout } = await execFileAsync('git', [
          '-C',
          repoPath,
          'for-each-ref',
          '--format=%(refname)',
          'refs/namespaces/',
        ]);
        return stdout;
      };
      const countViews = (): Promise<number> =>
        db.collection('vault_user_views').countDocuments({});

      const refsBefore = await listNamespaceRefs();
      const viewsBefore = await countViews();

      const res = await fetch(`${BASE_URL}/internal/compose-view`, {
        method: 'POST',
        headers: {
          Authorization: AUTH_HEADER,
          [VAULT_CLIENT_FORMAT_HEADER]: FORMAT_VERSION,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          reader: { userId: null, groupIds: [] },
          expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
        }),
      });

      expect(res.status).toBe(400);
      expect(await listNamespaceRefs()).toBe(refsBefore);
      expect(await countViews()).toBe(viewsBefore);
    });

    // -------------------------------------------------------------------------
    // Test 2: squash auto-trigger after 1000+ commits
    // -------------------------------------------------------------------------

    // The scheduler tick interval is configurable via VAULT_MAINTENANCE_TICK_MS
    // (default 5 minutes in production). In CI the test harness sets a short
    // value (e.g. 5 s) so the squash trigger fires quickly after the
    // namespace's commit count exceeds the threshold.
    const tickIntervalMs = Number.parseInt(
      process.env.VAULT_MAINTENANCE_TICK_MS ?? `${5 * 60 * 1000}`,
      10,
    );
    // Allow up to 12 ticks of waiting for the squash to fire, capped at 8 min.
    const squashWaitMs = Math.min(tickIntervalMs * 12, 8 * 60 * 1000);
    // Drain budget: 1001 sequential placements take ~50 ms each on healthy CI,
    // but allow generous slack so a slow runner does not flake.
    const drainWaitMs = 3 * 60 * 1000;
    const squashTestTimeoutMs = drainWaitMs + squashWaitMs + 30_000;

    it('namespace history is squashed to depth=1 after exceeding VAULT_SQUASH_COMMIT_THRESHOLD commits', {
      timeout: squashTestTimeoutMs,
    }, async () => {
      // This test issues 1001 place-pages instructions, one new page each, into
      // a dedicated namespace to drive the version counter past the squash
      // threshold (default: 1000).  It then waits for the maintenance
      // scheduler to fire (poll up to 8 minutes) and asserts that the
      // namespace's commit chain has been squashed to a root commit (depth=1,
      // i.e. no parents).

      const { gid, ns: squashNs } = newGroup();
      const db = requireDb();

      const COMMIT_COUNT = 1001; // one above the default threshold of 1000

      // Pre-create page and revision documents in bulk for efficiency.
      const docs = Array.from({ length: COMMIT_COUNT }, (_, i) =>
        pageDocs(
          gid,
          `/squash-test/page-${i.toString().padStart(5, '0')}`,
          `# Squash Test Page ${i}\nContent for commit ${i}.`,
        ),
      );
      await db.collection('revisions').insertMany(docs.map((d) => d.revision));
      await db.collection('pages').insertMany(docs.map((d) => d.page));
      const { insertedIds } = await db
        .collection('vault_instructions')
        .insertMany(
          docs.map((d) => ({
            op: 'place-pages',
            payload: { pageIds: [d.page._id.toHexString()] },
            issuedAt: new Date(),
            processedAt: null,
            abandonedAt: null,
            attempts: 0,
            lastError: null,
          })),
        );
      const squashInstructions = { _id: { $in: Object.values(insertedIds) } };

      // Wait for all instructions to be processed within the drain budget.
      const drainDeadline = Date.now() + drainWaitMs;
      while (Date.now() < drainDeadline) {
        // biome-ignore lint/performance/noAwaitInLoops: polling loop — must check state sequentially with delay between attempts
        const unprocessedCount = await db
          .collection('vault_instructions')
          .countDocuments({
            ...squashInstructions,
            processedAt: null,
            abandonedAt: null,
          });

        if (unprocessedCount === 0) {
          break;
        }

        await new Promise((resolve) => setTimeout(resolve, 2000));
      }

      // Confirm no instruction was abandoned.
      const failedCount = await db
        .collection('vault_instructions')
        .countDocuments({ ...squashInstructions, abandonedAt: { $ne: null } });
      expect(failedCount).toBe(0);

      // Wait for the next scheduler tick to perform the squash within the
      // computed squash budget.
      const squashDeadline = Date.now() + squashWaitMs;
      let squashed = false;

      while (Date.now() < squashDeadline) {
        // biome-ignore lint/performance/noAwaitInLoops: polling loop — must check state sequentially with delay between attempts
        const stateDoc = await db
          .collection('vault_namespace_state')
          .findOne({ namespace: squashNs });

        if (stateDoc != null && stateDoc.version === 1) {
          squashed = true;
          break;
        }

        // Poll every ~tick/2 so we notice the squash promptly without burning
        // CPU; clamp between 500 ms and 5 s for sane behavior.
        const pollMs = Math.min(Math.max(tickIntervalMs / 2, 500), 5_000);
        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }

      // After squash, version must be reset to 1.
      expect(squashed).toBe(true);

      const stateAfterSquash = await db
        .collection('vault_namespace_state')
        .findOne({ namespace: squashNs });

      expect(stateAfterSquash?.version).toBe(1);
      expect(stateAfterSquash?.commitOid).toMatch(/^[0-9a-f]{40}$/);

      // The namespace HEAD is a single root commit that still holds every page.
      const { stdout: depth } = await execFileAsync('git', [
        '-C',
        requireRepoPath(),
        'rev-list',
        '--count',
        `refs/namespaces/${squashNs}/refs/heads/main`,
      ]);
      expect(Number(depth.trim())).toBe(1);
      expect(await listNamespaceFiles(squashNs)).toHaveLength(COMMIT_COUNT);
    });

    // -------------------------------------------------------------------------
    // Test 3: gc / clone concurrency — clone must not be corrupted by gc
    // -------------------------------------------------------------------------

    it('a git clone started concurrently with gc completes successfully without corruption', {
      timeout: 180_000,
    }, async () => {
      // This test exercises the requirement that git gc (which prunes loose
      // objects and rewrites packs) must not corrupt an in-flight clone.
      // The git protocol uses pack negotiation (stateless RPC over HTTP), so
      // the pack data is assembled and streamed before gc can affect it.
      //
      // Strategy:
      //  1. Prepare a namespace with enough data to produce a non-trivial pack.
      //  2. Start a gc trigger via the maintenance endpoint (async, non-awaited).
      //  3. Immediately start a git clone.
      //  4. Await both operations.
      //  5. Assert both succeed and the clone repo is valid.

      const { gid } = newGroup();
      const concurrencyUserId = 'cafebabedeadbeef00000003';

      // --- Step 1: Populate the namespace with some pages ---
      const setupPageCount = 50;
      for (let i = 0; i < setupPageCount; i++) {
        // biome-ignore lint/performance/noAwaitInLoops: pages must be inserted sequentially to avoid concurrent writes to the same bare repo
        await placePageAndWait({
          gid,
          pagePath: `/gc-concurrency/page-${i.toString().padStart(3, '0')}`,
          bodyText: `# GC Concurrency Test Page ${i}\n${'Content line.\n'.repeat(20)}`,
        });
      }

      // --- Step 2: Compose a view for the test user ---
      const { viewRef } = await callComposeView(concurrencyUserId, [gid]);

      const cloneTarget = path.join(tmpDir, 'gc-concurrency-clone');

      // --- Step 3: Start gc and clone concurrently ---
      // triggerGcAndWait sends POST /internal/maintenance/trigger-gc and awaits
      // the response, which arrives only after git gc finishes.
      const gcPromise = triggerGcAndWait();

      // git clone is started immediately after gc is dispatched — they run in parallel.
      const clonePromise = execFileAsync('git', [
        'clone',
        '--config',
        `http.extraheader=Authorization: ${AUTH_HEADER}`,
        '--config',
        `http.extraheader=${VAULT_CLIENT_FORMAT_HEADER}: ${FORMAT_VERSION}`,
        '--config',
        `http.extraheader=x-vault-view-ref: ${viewRef}`,
        `${BASE_URL}/internal/git`,
        cloneTarget,
      ]);

      // --- Step 4: Await both ---
      const [gcResult] = await Promise.all([gcPromise, clonePromise]);

      // --- Step 5: Assertions ---

      // gc must have completed with a measurable elapsed time.
      expect(gcResult.elapsedMs).toBeGreaterThan(0);

      // The clone directory must exist and be a valid git repository.
      const gitDir = path.join(cloneTarget, '.git');
      const stat = await fs.promises.stat(gitDir);
      expect(stat.isDirectory()).toBe(true);

      // `git fsck` must report no errors in the cloned repository.
      const { stdout: fsckOutput, stderr: fsckStderr } = await execFileAsync(
        'git',
        ['fsck', '--strict', '--full'],
        { cwd: cloneTarget },
      );
      // git fsck exits 0 and produces no error output when the repo is clean.
      // We assert that neither stdout nor stderr contains "error" or "corrupt".
      const fsckCombined = (fsckOutput + fsckStderr).toLowerCase();
      expect(fsckCombined).not.toContain('error');
      expect(fsckCombined).not.toContain('corrupt');

      // Verify HEAD is a valid commit in the cloned repo.
      const { stdout: headOid } = await execFileAsync(
        'git',
        ['rev-parse', 'HEAD'],
        { cwd: cloneTarget },
      );
      expect(headOid.trim()).toMatch(/^[0-9a-f]{40}$/);

      // The loose object count after gc should be lower than or equal to the
      // count before (packing + pruning reduces loose objects).
      expect(gcResult.looseObjectCountAfter).toBeLessThanOrEqual(
        gcResult.looseObjectCountBefore,
      );
    });

    // -------------------------------------------------------------------------
    // Test 4: namespace pages survive gc
    // -------------------------------------------------------------------------

    it('keeps every page of a namespace when a page is written after gc', {
      timeout: 120_000,
    }, async () => {
      const { gid, ns } = newGroup();
      await placeNewPages(gid, 3);

      await triggerGcAndWait();
      expect(packedRefsExist()).toBe(false);
      await placeNewPages(gid, 1);

      expect(await listNamespaceFiles(ns)).toHaveLength(4);
    });

    // The tests below run last: every rebuild they issue wipes every namespace
    // and places every page in the database again.
    describe('rebuilds', () => {
      beforeAll(async () => {
        // Only the pages each test seeds below are placed again by its rebuild.
        await requireDb().collection('pages').deleteMany({});
      });

      async function rebuildVault(): Promise<void> {
        const rebuild = await insertInstructionAndSettle('rebuild', {
          runId: newObjectId().toHexString(),
        });
        expect(rebuild.processed).toBe(true);
      }

      /** Deletes the group's pages from the database without placing them, as a missed notification would. */
      async function deletePagesOf(gid: string): Promise<void> {
        await requireDb()
          .collection('pages')
          .deleteMany({ 'grantedGroups.item': newObjectId(gid) });
      }

      it('a rebuild wipes the composed views and the files of pages gone from the database, and places the pages in it again', {
        timeout: 120_000,
      }, async () => {
        const kept = newGroup();
        const gone = newGroup();
        await placeNewPages(kept.gid, 2);
        await placeNewPages(gone.gid, 2);
        const view = await callComposeView('cafebabedeadbeef00000006', [
          kept.gid,
          gone.gid,
        ]);
        await deletePagesOf(gone.gid);

        await rebuildVault();

        const db = requireDb();
        expect(await resolveRef(namespaceRef(gone.ns))).toBeNull();
        expect(await resolveRef(namespaceRef(view.viewRef))).toBeNull();
        expect(await db.collection('vault_user_views').countDocuments()).toBe(
          0,
        );
        expect(await listNamespaceFiles(kept.ns)).toHaveLength(2);
        expect(await resolveRef(SPARSE_FILTER_REF)).not.toBeNull();
      });

      it('a rebuild also wipes a namespace ref the state has no record of', {
        timeout: 120_000,
      }, async () => {
        const { gid, ns } = newGroup();
        await placeNewPages(gid, 2);
        // The state of a namespace whose write failed between the ref update
        // and the state write.
        await requireDb()
          .collection('vault_namespace_state')
          .deleteOne({ namespace: ns });
        await deletePagesOf(gid);

        await rebuildVault();

        expect(await resolveRef(namespaceRef(ns))).toBeNull();

        await placeNewPages(gid, 1);
        expect(await listNamespaceFiles(ns)).toHaveLength(1);
      });

      describe('while refs are packed', () => {
        afterEach(async () => {
          if (packedRefsExist()) {
            await rebuildVault();
          }
        });

        it('refuses writes until a rebuild clears the packed refs, which then places the refused page too', {
          timeout: 120_000,
        }, async () => {
          const { gid, ns } = newGroup();
          await placeNewPages(gid, 3);
          await packAllRefs();

          const refused = await placeNewPageExpectingRefusal(gid);
          expect(await listNamespaceFiles(ns)).toHaveLength(3);

          await rebuildVault();
          expect(packedRefsExist()).toBe(false);

          // The rebuild supersedes the refused instruction, so no later drain
          // replays it, and places every page of the database itself.
          expect((await findInstruction(refused))?.processedAt).toBeInstanceOf(
            Date,
          );
          expect(await listNamespaceFiles(ns)).toHaveLength(4);
        });

        it('refuses a write to a namespace whose ref is also loose, or that has no ref yet', {
          timeout: 120_000,
        }, async () => {
          const loose = newGroup();
          const fresh = newGroup();
          await placeNewPages(loose.gid, 3);
          const head = await resolveRef(namespaceRef(loose.ns));
          const filterOid = await resolveRef(SPARSE_FILTER_REF);
          await packAllRefs();
          const looseRefFile = path.join(
            requireRepoPath(),
            namespaceRef(loose.ns),
          );
          await fs.promises.mkdir(path.dirname(looseRefFile), {
            recursive: true,
          });
          await fs.promises.writeFile(looseRefFile, `${head}\n`);

          await placeNewPageExpectingRefusal(loose.gid);
          expect(await listNamespaceFiles(loose.ns)).toHaveLength(3);

          await placeNewPageExpectingRefusal(fresh.gid);
          expect(await resolveRef(namespaceRef(fresh.ns))).toBeNull();

          await deletePagesOf(loose.gid);
          await deletePagesOf(fresh.gid);
          await rebuildVault();
          expect(packedRefsExist()).toBe(false);
          expect(await resolveRef(namespaceRef(loose.ns))).toBeNull();
          expect(await resolveRef(SPARSE_FILTER_REF)).toBe(filterOid);

          await placeNewPages(loose.gid, 1);
          expect(await listNamespaceFiles(loose.ns)).toHaveLength(1);
        });

        it('refuses compose-view until a rebuild, even for a view composed before', {
          timeout: 120_000,
        }, async () => {
          const { gid } = newGroup();
          const cachedUserId = 'cafebabedeadbeef00000004';
          const newUserId = 'cafebabedeadbeef00000005';
          await placeNewPages(gid, 1);
          await callComposeView(cachedUserId, [gid]);
          await packAllRefs();

          await expect(callComposeView(cachedUserId, [gid])).rejects.toThrow(
            /compose-view returned 500/,
          );
          await expect(callComposeView(newUserId, [gid])).rejects.toThrow(
            /compose-view returned 500/,
          );

          await rebuildVault();
          const { commitOid } = await callComposeView(cachedUserId, [gid]);
          expect(commitOid).toMatch(/^[0-9a-f]{40}$/);
        });

        it('gc leaves packed-refs and the refs in it as they are', {
          timeout: 120_000,
        }, async () => {
          const { gid, ns } = newGroup();
          await placeNewPages(gid, 2);
          const head = await resolveRef(namespaceRef(ns));
          await packAllRefs();

          await triggerGcAndWait();

          expect(packedRefsExist()).toBe(true);
          expect(await resolveRef(namespaceRef(ns))).toBe(head);
          expect(await listNamespaceFiles(ns)).toHaveLength(2);
        });
      });
    });
  },
);
