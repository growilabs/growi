/**
 * Processing the placement instructions (place-pages, reconcile, rebuild)
 * with the real processor, watcher, placer, reconcile runner, a real bare
 * repository and a real MongoDB: requeueing at the tail, never giving up,
 * the format gate, the rebuild superseding what came before, and the retry
 * state shown in vault_sync_state.
 *
 * Each test runs while this worker's in-process server is stopped, with its
 * own watcher or direct processInstruction calls. The rebuilds wipe every
 * namespace, so the tests that issue one run last.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import { PageGrant } from '@growi/core';
import {
  VAULT_PLACEMENT_FORMAT_VERSION,
  type VaultReconcileScope,
} from '@growi/core/dist/interfaces/vault';
import type { Logger } from '@growi/logger';
import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MockProxy } from 'vitest-mock-extended';

import { PageModel } from '../models/page.js';
import { VaultNamespaceStateModel } from '../models/vault-namespace-state.js';
import { VaultPagePlacementModel } from '../models/vault-page-placement.js';
import { VaultReconcileRunModel } from '../models/vault-reconcile-run.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import { createInstructionRetries } from '../services/instruction-retry-state.js';
import {
  loadFormatState,
  readFormatState,
} from '../services/vault-format-gate.js';
import { processInstruction } from '../services/vault-instruction-processor.js';
import { readRef } from '../services/vault-repo-storage.js';
import {
  deferred,
  findInstruction,
  issueInstruction,
  noWait,
  readFileAtHead,
  revisionFixtures,
  runWatcher,
  type Sleep,
  waitUntil,
  waitUntilSettled,
} from './setup/instruction-integ-helpers.js';
import {
  expectTreeMatchesList,
  filesIn,
  grantedGroups,
  groups,
  headRef,
  ns,
  plantUnrecordedFile,
} from './setup/placement-integ-helpers.js';
import { withServerStopped } from './setup/with-server-stopped.js';

// One logger per name: the in-process server shares this module graph.
const loggers = vi.hoisted(() => new Map<string, MockProxy<Logger>>());

vi.mock('@growi/logger', async (importOriginal) => {
  const { mock } = await import('vitest-mock-extended');
  return {
    ...(await importOriginal<typeof import('@growi/logger')>()),
    loggerFactory: (name: string): MockProxy<Logger> => {
      const existing = loggers.get(name);
      if (existing != null) {
        return existing;
      }
      const created = mock<Logger>();
      loggers.set(name, created);
      return created;
    },
  };
});

function processorErrorMessages(): string[] {
  const logger = loggers.get('growi:vault-manager:vault-instruction-processor');
  return (logger?.error.mock.calls ?? []).map(([, message]) => String(message));
}

const { ObjectId } = mongoose.Types;

const BODY_PREFIX = 'placement-instruction body of ';
const { insertRevision, deleteOwnRevisions } = revisionFixtures(BODY_PREFIX);
const body = (label: string): string => `${BODY_PREFIX}${label}`;

/** Seeds a page granted to `gids`, shaped like a document GROWI writes. */
async function seedPage(
  path: string,
  gids: readonly string[],
  _id: mongoose.Types.ObjectId = new ObjectId(),
): Promise<string> {
  const revision = new ObjectId(await insertRevision(path));
  await PageModel.collection.insertOne({
    _id,
    path,
    grant: PageGrant.GRANT_USER_GROUP,
    grantedUsers: [],
    grantedGroups: grantedGroups(gids),
    revision,
    isEmpty: false,
    status: 'published',
    parent: new ObjectId(),
  });
  return _id.toHexString();
}

/** Seeds `count` pages under `root` placed nowhere (no revision), to fill reconcile chunks. */
async function seedFillers(root: string, count: number): Promise<void> {
  await PageModel.collection.insertMany(
    Array.from({ length: count }, (_, index) => ({
      _id: new ObjectId(),
      path: `${root}/filler-${index}`,
      grant: PageGrant.GRANT_PUBLIC,
      isEmpty: false,
      status: 'published',
    })),
  );
}

/** Page ids in ascending order. */
function ascendingIds(count: number): mongoose.Types.ObjectId[] {
  return Array.from({ length: count }, () => new ObjectId()).sort((a, b) =>
    a.toHexString().localeCompare(b.toHexString()),
  );
}

const uniqueRoot = (label: string): string =>
  `/${label}-${new ObjectId().toHexString()}`;

const newRunId = (): string => new ObjectId().toHexString();

const issuePlacePages = (pageIds: readonly string[]) =>
  issueInstruction('place-pages', { pageIds });

const issueReconcile = (
  runId: string,
  scope: VaultReconcileScope,
  maxPages: number | null = null,
) => issueInstruction('reconcile', { runId, scope, maxPages });

const issueRebuild = (runId: string) => issueInstruction('rebuild', { runId });

function runOf(runId: string) {
  return VaultReconcileRunModel.findById(runId).lean().exec();
}

async function applyRetryState() {
  return (await VaultSyncStateModel.getSingleton())?.applyRetry ?? null;
}

async function setStoredFormatVersion(version: number | null): Promise<void> {
  await VaultSyncStateModel.updateOne(
    { _id: 'singleton' },
    { $set: { contentFormatVersion: version } },
    { upsert: true },
  );
  await loadFormatState();
}

/** Runs the scenario with the server stopped, on a vault whose content format is current. */
function inStoppedServer(scenario: () => Promise<void>): Promise<void> {
  return withServerStopped(
    async () => {
      await VaultPagePlacementModel.init();
      await setStoredFormatVersion(VAULT_PLACEMENT_FORMAT_VERSION);
      await VaultSyncStateModel.setApplyRetry(null);
      await scenario();
    },
    {
      cleanup: async () => {
        await PageModel.collection.deleteMany({});
        await deleteOwnRevisions();
      },
    },
  );
}

const neverAborted = (): AbortSignal => new AbortController().signal;

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'processing the placement instructions (integration)',
  () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('applies a place-pages instruction and marks it processed', async () => {
      await inStoppedServer(async () => {
        const [g1] = groups(1);
        const id = await seedPage('/placed', [g1]);

        await runWatcher({ sleep: noWait }, async () => {
          const instruction = await issuePlacePages([id]);
          const settled = await waitUntilSettled(instruction);

          expect(settled.abandonedAt).toBeNull();
          expect(await readFileAtHead(ns(g1), 'placed.md')).toBe(
            body('/placed'),
          );
          await expectTreeMatchesList(ns(g1));
        });
      });
    });

    it('alternates the steps of a reconcile with the other instructions', async () => {
      await inStoppedServer(async () => {
        const root = uniqueRoot('interleave');
        // One chunk and one more page: the reconcile takes two steps.
        await seedFillers(root, 501);
        const [g1] = groups(1);
        const pageId = await seedPage('/interleaved', [g1]);
        const runId = newRunId();
        const reconcile = await issueReconcile(runId, {
          kind: 'subtree',
          pagePath: root,
        });
        const placement = await issuePlacePages([pageId]);

        const placedAtEachStep: boolean[] = [];
        const advance = VaultReconcileRunModel.advance.bind(
          VaultReconcileRunModel,
        );
        vi.spyOn(VaultReconcileRunModel, 'advance').mockImplementation(
          async (...args) => {
            placedAtEachStep.push(
              (await findInstruction(placement))?.processedAt != null,
            );
            return advance(...args);
          },
        );

        await runWatcher({ sleep: noWait }, async () => {
          await waitUntilSettled(reconcile);
        });

        expect(placedAtEachStep).toEqual([false, true]);
        expect(await readFileAtHead(ns(g1), 'interleaved.md')).toBe(
          body('/interleaved'),
        );
        expect(await runOf(runId)).toMatchObject({
          status: 'done',
          placedPageCount: 501,
        });
      });
    });

    it('picks an unprocessed reconcile up on the next start and continues it from its cursor', async () => {
      await inStoppedServer(async () => {
        const root = uniqueRoot('resume');
        const [g1] = groups(1);
        const [beforeId, cursorId, afterId] = ascendingIds(3);
        await seedPage(`${root}/before`, [g1], beforeId);
        await seedPage(`${root}/after`, [g1], afterId);
        const runId = newRunId();
        const scope: VaultReconcileScope = { kind: 'subtree', pagePath: root };
        // As a previous process left it: the run's cursor past the first page.
        await VaultReconcileRunModel.startOrLoad(runId, scope, false, null);
        await VaultReconcileRunModel.advance(runId, cursorId.toHexString(), 1);
        const reconcile = await issueReconcile(runId, scope);

        await runWatcher({ sleep: noWait }, async () => {
          const settled = await waitUntilSettled(reconcile);
          expect(settled.abandonedAt).toBeNull();
        });

        expect(await filesIn(ns(g1))).toEqual([`${root.slice(1)}/after.md`]);
        expect(await runOf(runId)).toMatchObject({
          status: 'done',
          placedPageCount: 2,
        });
      });
    });

    it('leaves a reconcile stopped between its steps unprocessed and unattempted, and finishes it on the next start', async () => {
      await inStoppedServer(async () => {
        const root = uniqueRoot('restart');
        await seedFillers(root, 501);
        const runId = newRunId();
        const reconcile = await issueReconcile(runId, {
          kind: 'subtree',
          pagePath: root,
        });
        const firstStepDone = deferred();
        // The first step waits for this, so stop() comes before it returns.
        const firstStepMayReturn = deferred();
        const advance = VaultReconcileRunModel.advance.bind(
          VaultReconcileRunModel,
        );
        vi.spyOn(VaultReconcileRunModel, 'advance').mockImplementationOnce(
          async (...args) => {
            await advance(...args);
            firstStepDone.resolve();
            await firstStepMayReturn.promise;
          },
        );

        await runWatcher({ sleep: noWait }, async (watcher) => {
          await firstStepDone.promise;
          const stopping = watcher.stop();
          firstStepMayReturn.resolve();
          await stopping;
        });

        const stopped = await findInstruction(reconcile);
        expect(stopped).toMatchObject({
          processedAt: null,
          abandonedAt: null,
          attempts: 0,
        });
        expect(await runOf(runId)).toMatchObject({ status: 'running' });

        await runWatcher({ sleep: noWait }, async () => {
          await waitUntilSettled(reconcile);
        });

        // Each page counted once: the run went on from its cursor.
        expect(await runOf(runId)).toMatchObject({
          status: 'done',
          placedPageCount: 501,
        });
      });
    });

    it('records every namespace state and narrows the record before marking a place-pages processed, when a recording failed', async () => {
      await inStoppedServer(async () => {
        const [ga, gb] = groups(2).sort();
        const id = await seedPage('/recorded', [ga, gb]);
        // Both in-lock recordings fail, then the first completion after the
        // lock: placing the page throws with the record still widened.
        vi.spyOn(VaultNamespaceStateModel, 'upsertNamespace')
          .mockRejectedValueOnce(new Error('state store unavailable'))
          .mockRejectedValueOnce(new Error('state store unavailable'))
          .mockRejectedValueOnce(new Error('state store still unavailable'));
        const instruction = await issuePlacePages([id]);

        const outcome = await processInstruction(instruction.toHexString(), {
          signal: neverAborted(),
          sleep: noWait,
        });

        expect(outcome).toBe('processed');
        await Promise.all(
          [ns(ga), ns(gb)].map(async (namespace) => {
            const state =
              await VaultNamespaceStateModel.findByNamespace(namespace);
            expect(state?.commitOid, namespace).toBe(
              await readRef(headRef(namespace)),
            );
          }),
        );
        const record = (await VaultPagePlacementModel.findByPageIds([id])).get(
          id,
        );
        expect(record?.blobOid).not.toBeNull();
        await expectTreeMatchesList(ns(ga), ns(gb));
      });
    });

    it('writes the retry state on the first failure and every 20th, waits longer after each, and clears it on success', async () => {
      await inStoppedServer(async () => {
        const [g1] = groups(1);
        const id = await seedPage('/retried', [g1]);
        const instruction = (await issuePlacePages([id])).toHexString();
        const findRecords = vi
          .spyOn(PageModel, 'findRecordsByIds')
          .mockRejectedValue(new Error('pages unavailable'));
        const retryWrites = vi.spyOn(VaultSyncStateModel, 'setApplyRetry');
        const retries = createInstructionRetries();
        const options = { signal: neverAborted(), sleep: noWait, retries };

        const delays: number[] = [];
        for (let attempt = 1; attempt <= 21; attempt++) {
          // biome-ignore lint/performance/noAwaitInLoops: the attempts of one instruction are sequential
          const outcome = await processInstruction(instruction, options);
          expect(outcome).toMatchObject({ kind: 'requeue' });
          if (typeof outcome === 'object') {
            delays.push(outcome.delayMs);
          }
          if (attempt === 1) {
            expect(await applyRetryState()).toEqual({
              op: 'place-pages',
              attempts: 1,
              since: expect.any(Date),
              lastError: 'pages unavailable',
            });
          }
        }

        expect(delays.slice(0, 7)).toEqual([
          1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 30_000,
        ]);
        expect(
          retryWrites.mock.calls.map(([retry]) => retry?.attempts),
        ).toEqual([1, 21]);
        expect(
          (await findInstruction(new ObjectId(instruction)))?.attempts,
        ).toBe(0);

        findRecords.mockRestore();
        expect(await processInstruction(instruction, options)).toBe(
          'processed',
        );
        expect(await applyRetryState()).toBeNull();
        expect(await readFileAtHead(ns(g1), 'retried.md')).toBe(
          body('/retried'),
        );
      });
    });

    it('waits before requeueing a failed instruction without holding the queue, and clears the retry state once it succeeds', async () => {
      await inStoppedServer(async () => {
        const [g1, g2] = groups(2);
        const failingId = await seedPage('/fails-once', [g1]);
        const laterId = await seedPage('/later', [g2]);
        const realFind = PageModel.findRecordsByIds.bind(PageModel);
        vi.spyOn(PageModel, 'findRecordsByIds').mockImplementation((ids) =>
          ids.includes(failingId)
            ? Promise.reject(new Error('pages unavailable'))
            : realFind(ids),
        );
        const waitEnded = deferred();
        const waits: number[] = [];
        const sleep: Sleep = async (ms) => {
          waits.push(ms);
          await waitEnded.promise;
        };

        await runWatcher({ sleep }, async () => {
          const failing = await issuePlacePages([failingId]);
          await waitUntil(
            async () => (await applyRetryState()) != null,
            'the retry state of the failing instruction',
          );
          const later = await issuePlacePages([laterId]);
          await waitUntilSettled(later);

          expect(waits).toEqual([1_000]);
          expect((await findInstruction(failing))?.processedAt).toBeNull();
          expect(await applyRetryState()).toMatchObject({
            op: 'place-pages',
            attempts: 1,
          });

          vi.mocked(PageModel.findRecordsByIds).mockImplementation(realFind);
          waitEnded.resolve();
          await waitUntilSettled(failing);
        });

        expect(await applyRetryState()).toBeNull();
        expect(await readFileAtHead(ns(g1), 'fails-once.md')).toBe(
          body('/fails-once'),
        );
        expect(await readFileAtHead(ns(g2), 'later.md')).toBe(body('/later'));
      });
    });

    it('abandons a place-pages that carries more page ids than one placement takes, placing nothing', async () => {
      await inStoppedServer(async () => {
        const [g1] = groups(1);
        const id = await seedPage('/oversized', [g1]);
        const pageIds = [
          id,
          ...Array.from({ length: 500 }, () => new ObjectId().toHexString()),
        ];
        const instruction = await issuePlacePages(pageIds);

        const outcome = await processInstruction(instruction.toHexString(), {
          signal: neverAborted(),
          sleep: noWait,
        });

        expect(outcome).toBe('abandoned');
        expect(await findInstruction(instruction)).toMatchObject({
          processedAt: null,
          abandonedAt: expect.any(Date),
          attempts: 0,
        });
        expect(await filesIn(ns(g1))).toEqual([]);
      });
    });

    it('fails the run of a malformed reconcile before abandoning it', async () => {
      await inStoppedServer(async () => {
        const runId = newRunId();
        await VaultReconcileRunModel.startOrLoad(
          runId,
          { kind: 'all' },
          false,
          null,
        );
        // No scope: the reconcile can never be applied.
        const instruction = await issueInstruction('reconcile', {
          runId,
          maxPages: null,
        });

        const outcome = await processInstruction(instruction.toHexString(), {
          signal: neverAborted(),
          sleep: noWait,
        });

        expect(outcome).toBe('abandoned');
        expect(await findInstruction(instruction)).toMatchObject({
          abandonedAt: expect.any(Date),
          attempts: 0,
        });
        expect(await runOf(runId)).toMatchObject({
          status: 'failed',
          failure: { kind: 'error', message: expect.any(String) },
        });
      });
    });

    it('creates no run for a malformed reconcile whose run never started', async () => {
      await inStoppedServer(async () => {
        const runId = newRunId();
        const instruction = await issueInstruction('reconcile', {
          runId,
          scope: { kind: 'subtree', pagePath: 'not-a-page-path' },
          maxPages: null,
        });

        const outcome = await processInstruction(instruction.toHexString(), {
          signal: neverAborted(),
          sleep: noWait,
        });

        expect(outcome).toBe('abandoned');
        expect(await runOf(runId)).toBeNull();
      });
    });

    // The tests below issue rebuilds, which wipe every namespace.

    it('keeps requeueing an instruction that fails every time, never abandoning it, while the others and a rebuild go on', async () => {
      await inStoppedServer(async () => {
        const [g1, g2] = groups(2);
        const blockedId = await seedPage('/blocked', [g1]);
        const otherId = await seedPage('/other', [g2]);
        // A file the placement list does not know of, where the page's file goes.
        await plantUnrecordedFile(ns(g1), 'blocked.md/unrecorded.md');

        const blocked = await issuePlacePages([blockedId]);
        await runWatcher({ sleep: noWait }, async () => {
          await waitUntil(
            async () => (await applyRetryState()) != null,
            'the blocked instruction to fail',
          );
          const other = await issuePlacePages([otherId]);
          await waitUntilSettled(other);
          expect(await readFileAtHead(ns(g2), 'other.md')).toBe(body('/other'));
        });

        expect(await findInstruction(blocked)).toMatchObject({
          processedAt: null,
          abandonedAt: null,
          attempts: 0,
        });
        expect(processorErrorMessages()).toContainEqual(
          expect.stringContaining(
            'git holds a file the placement list does not know of',
          ),
        );

        const runId = newRunId();
        // A restart in between: the drain picks the blocked instruction up again.
        await runWatcher({ sleep: noWait }, async () => {
          const rebuild = await issueRebuild(runId);
          await waitUntilSettled(rebuild);
          // Its requeued copy is skipped, as the rebuild marked it processed.
          await waitUntil(
            async () => (await applyRetryState()) == null,
            'the retry state to be cleared',
          );
        });

        expect((await findInstruction(blocked))?.processedAt).not.toBeNull();
        expect(await runOf(runId)).toMatchObject({ status: 'done' });
        // The wipe removed the unknown file, so the rebuild placed the page.
        expect(await filesIn(ns(g1))).toEqual(['blocked.md']);
        await expectTreeMatchesList(ns(g1), ns(g2));
      });
    });

    it('marks the earlier instructions processed on a rebuild and fails the runs they drive', async () => {
      await inStoppedServer(async () => {
        const root = uniqueRoot('superseded');
        await seedFillers(root, 501);
        const scope: VaultReconcileScope = { kind: 'subtree', pagePath: root };
        const startedRunId = newRunId();
        const started = await issueReconcile(startedRunId, scope);
        const unstartedRunId = newRunId();
        const unstarted = await issueReconcile(unstartedRunId, scope);
        const placement = await issuePlacePages([new ObjectId().toHexString()]);
        const options = { signal: neverAborted(), sleep: noWait };
        expect(
          await processInstruction(started.toHexString(), options),
        ).toEqual({ kind: 'requeue', delayMs: 0 });
        expect(await runOf(startedRunId)).toMatchObject({ status: 'running' });

        const rebuildRunId = newRunId();
        const rebuild = await issueRebuild(rebuildRunId);
        await processInstruction(rebuild.toHexString(), options);

        for (const id of [started, unstarted, placement]) {
          // biome-ignore lint/performance/noAwaitInLoops: three instructions
          expect((await findInstruction(id))?.processedAt).not.toBeNull();
        }
        const superseded = {
          status: 'failed',
          failure: { kind: 'error', message: 'superseded by a rebuild' },
        };
        expect(await runOf(startedRunId)).toMatchObject(superseded);
        expect(await runOf(unstartedRunId)).toMatchObject(superseded);
        expect(await runOf(rebuildRunId)).toMatchObject({ status: 'running' });
        expect(await processInstruction(started.toHexString(), options)).toBe(
          'skipped',
        );
      });
    });

    it('places nothing while a rebuild is required, fails a reconcile run as rebuild-required, and places again after a rebuild', async () => {
      await inStoppedServer(async () => {
        await setStoredFormatVersion(null);
        expect(readFormatState().kind).toBe('rebuild-required');
        const [g1] = groups(1);
        const id = await seedPage('/gated', [g1]);
        const reconcileRunId = newRunId();
        const rebuildRunId = newRunId();

        await runWatcher({ sleep: noWait }, async () => {
          const placement = await issuePlacePages([id]);
          const reconcile = await issueReconcile(reconcileRunId, {
            kind: 'page',
            pagePath: '/gated',
          });
          expect((await waitUntilSettled(placement)).abandonedAt).toBeNull();
          expect((await waitUntilSettled(reconcile)).abandonedAt).toBeNull();

          expect(await filesIn(ns(g1))).toEqual([]);
          expect(
            (await VaultPagePlacementModel.findByPageIds([id])).has(id),
          ).toBe(false);
          expect(await runOf(reconcileRunId)).toMatchObject({
            status: 'failed',
            failure: { kind: 'rebuild-required' },
          });

          await waitUntilSettled(await issueRebuild(rebuildRunId));
          expect(readFormatState().kind).toBe('ready');
          expect(await runOf(rebuildRunId)).toMatchObject({ status: 'done' });

          await waitUntilSettled(await issuePlacePages([id]));
          expect(await readFileAtHead(ns(g1), 'gated.md')).toBe(body('/gated'));
        });
      });
    });
  },
);
