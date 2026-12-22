/**
 * VaultInstructionWatcher with the real processor, the real placer, a real
 * bare repository and a real MongoDB: the startup drain, stopping and
 * restarting, and what it does with instructions it cannot apply.
 *
 * Each test runs its own watcher while this worker's in-process server is
 * stopped, so it can choose how the watcher waits between retries. A
 * "restart" is that watcher's stop() followed by start().
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VaultInstructionModel } from '../models/vault-instruction.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import { createVaultInstructionWatcher } from '../services/vault-instruction-watcher.js';
import {
  deferred,
  delay,
  findInstruction,
  issueInstruction,
  issuePlacePages,
  markFormatCurrent,
  noWait,
  readFileAtHead,
  runWatcher,
  type Sleep,
  waitUntilSettled,
  withinTimeout,
} from './setup/instruction-integ-helpers.js';
import {
  groups,
  interceptPlacementReads,
  ns,
  pageFixtures,
} from './setup/placement-integ-helpers.js';
import { withServerStopped } from './setup/with-server-stopped.js';

const waitUntilAborted: Sleep = (_ms, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener('abort', () => resolve(), { once: true });
  });

const REVISION_BODY_PREFIX = 'watcher-integ body ';
const { seedPage, deleteOwnPages } = pageFixtures(REVISION_BODY_PREFIX);
const body = (label: string): string => `${REVISION_BODY_PREFIX}${label}`;

async function clearResumeToken(): Promise<void> {
  await VaultSyncStateModel.updateOne(
    { _id: 'singleton' },
    { $set: { resumeToken: null } },
    { upsert: true },
  );
}

/** Inserts a document as an older version left it: no abandonedAt field at all. */
async function insertOldInstruction(
  op: string,
  payload: Record<string, unknown>,
  fields: { attempts: number; lastError: string | null },
): Promise<mongoose.Types.ObjectId> {
  const _id = new mongoose.Types.ObjectId();
  await VaultInstructionModel.collection.insertOne({
    _id,
    op,
    payload,
    issuedAt: new Date(),
    processedAt: null,
    ...fields,
  });
  return _id;
}

/** Seeds one page in a namespace of its own; returns its id and namespace. */
async function seedOwnPage(
  path: string,
  label: string,
): Promise<{ pageId: string; namespace: string }> {
  const [gid] = groups(1);
  return { pageId: await seedPage(path, gid, label), namespace: ns(gid) };
}

/** Places a page nothing else reads, and waits until that is settled. */
async function settleSentinel(label: string): Promise<void> {
  const { pageId } = await seedOwnPage(`/sentinel-${label}`, label);
  await waitUntilSettled(await issuePlacePages([pageId]));
}

function inStoppedServer(scenario: () => Promise<void>): Promise<void> {
  return withServerStopped(
    async () => {
      await clearResumeToken();
      await markFormatCurrent();
      await scenario();
    },
    {
      cleanup: async () => {
        vi.restoreAllMocks();
        await deleteOwnPages();
      },
    },
  );
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'VaultInstructionWatcher with the real placer',
  () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('leaves an instruction stopped while waiting to be requeued unprocessed and unattempted, and processes it on the next start', async () => {
      await inStoppedServer(async () => {
        const { pageId, namespace } = await seedOwnPage(
          '/stop/page',
          'after stop',
        );
        const firstAttemptFailed = deferred();
        interceptPlacementReads(pageId, (call) => {
          if (call === 1) {
            firstAttemptFailed.resolve();
            return Promise.reject(new Error('transient failure'));
          }
          return Promise.resolve();
        });

        await runWatcher({ sleep: waitUntilAborted }, async (watcher) => {
          const id = await issuePlacePages([pageId]);
          await firstAttemptFailed.promise;

          await watcher.stop();

          expect(await findInstruction(id)).toMatchObject({
            processedAt: null,
            abandonedAt: null,
            attempts: 0,
            lastError: null,
          });

          await watcher.start();

          const processed = await waitUntilSettled(id);
          expect(processed?.processedAt).not.toBeNull();
          expect(processed?.abandonedAt).toBeNull();
          expect(await readFileAtHead(namespace, 'stop/page.md')).toBe(
            body('after stop'),
          );
        });
      });
    });

    it('applies an instruction that both the startup drain and the change stream deliver only once', async () => {
      await inStoppedServer(async () => {
        const { pageId, namespace } = await seedOwnPage('/twice', 'once');
        let placements = 0;
        interceptPlacementReads(pageId, () => {
          placements += 1;
          return Promise.resolve();
        });

        await runWatcher({ sleep: noWait }, async (watcher) => {
          await settleSentinel('before stop');
          await watcher.stop();
          // Issued after the saved resume token, so the stream delivers it as well.
          const twice = await issuePlacePages([pageId]);

          await watcher.start();
          // Stream events arrive in insertion order: once the sentinel is
          // settled, the stream's copy of the instruction has been handled too.
          await settleSentinel('after start');

          expect((await findInstruction(twice))?.processedAt).not.toBeNull();
          expect(placements).toBe(1);
          expect(await readFileAtHead(namespace, 'twice.md')).toBe(
            body('once'),
          );
        });
      });
    });

    it('requeues an instruction that fails during the startup drain, applies the next one meanwhile, and applies it once it succeeds', async () => {
      await inStoppedServer(async () => {
        const failing = await seedOwnPage('/drain/failing', 'failing at first');
        const next = await seedOwnPage('/drain/next', 'next');
        interceptPlacementReads(failing.pageId, (call) =>
          call <= 2
            ? Promise.reject(new Error(`transient failure ${call}`))
            : Promise.resolve(),
        );
        const first = await issuePlacePages([failing.pageId]);
        const second = await issuePlacePages([next.pageId]);

        await runWatcher({ sleep: noWait }, async () => {
          expect((await waitUntilSettled(second)).processedAt).not.toBeNull();
          expect((await waitUntilSettled(first)).processedAt).not.toBeNull();
          expect(
            await readFileAtHead(failing.namespace, 'drain/failing.md'),
          ).toBe(body('failing at first'));
          expect(await readFileAtHead(next.namespace, 'drain/next.md')).toBe(
            body('next'),
          );
        });
      });
    });

    it('abandons an instruction that failed before this version without replaying it, and applies the others', async () => {
      await inStoppedServer(async () => {
        const failedBefore = await seedOwnPage('/legacy/old', 'old failure');
        const fresh = await seedOwnPage('/legacy/fresh', 'fresh');
        const old = await insertOldInstruction(
          'place-pages',
          { pageIds: [failedBefore.pageId] },
          { attempts: 3, lastError: 'old failure' },
        );
        const freshInstruction = await insertOldInstruction(
          'place-pages',
          { pageIds: [fresh.pageId] },
          { attempts: 0, lastError: null },
        );

        await runWatcher({ sleep: noWait }, async () => {
          const freshDoc = await waitUntilSettled(freshInstruction);
          expect(await findInstruction(old)).toMatchObject({
            abandonedAt: expect.any(Date),
            processedAt: null,
            attempts: 3,
            lastError: 'old failure',
          });
          expect(
            await readFileAtHead(failedBefore.namespace, 'legacy/old.md'),
          ).toBeNull();
          expect(freshDoc?.processedAt).not.toBeNull();
          expect(freshDoc?.abandonedAt ?? null).toBeNull();
          expect(await readFileAtHead(fresh.namespace, 'legacy/fresh.md')).toBe(
            body('fresh'),
          );
        });
      });
    });

    it('abandons instructions of an unknown or removed op placed directly in the collection and applies the one after them', async () => {
      await inStoppedServer(async () => {
        const { pageId, namespace } = await seedOwnPage(
          '/unknown-op/page',
          'after unknown op',
        );
        const unknown = await issueInstruction('grant-change-prefix', {
          namespace,
          oldPrefix: '/a',
          newPrefix: '/b',
        });
        const removed = await issueInstruction('upsert', {
          namespace,
          pageId,
          pagePath: '/unknown-op/other',
          revisionId: new mongoose.Types.ObjectId().toHexString(),
        });
        const next = await issuePlacePages([pageId]);

        await runWatcher({ sleep: noWait }, async () => {
          const nextDoc = await waitUntilSettled(next);
          for (const [id, op] of [
            [unknown, 'grant-change-prefix'],
            [removed, 'upsert'],
          ] as const) {
            // biome-ignore lint/performance/noAwaitInLoops: two documents to read
            expect(await findInstruction(id)).toMatchObject({
              abandonedAt: expect.any(Date),
              processedAt: null,
              attempts: 0,
              lastError: expect.stringContaining(op),
            });
          }
          expect(nextDoc.processedAt).not.toBeNull();
          expect(await readFileAtHead(namespace, 'unknown-op/page.md')).toBe(
            body('after unknown op'),
          );
          expect(
            await readFileAtHead(namespace, 'unknown-op/other.md'),
          ).toBeNull();
        });
      });
    });

    it('lets start() resolve while an instruction found pending is still being retried, and applies it once a retry succeeds', async () => {
      await inStoppedServer(async () => {
        const { pageId, namespace } = await seedOwnPage(
          '/background/page',
          'applied after start',
        );
        const secondAttemptStarted = deferred();
        const secondAttemptMayFinish = deferred();
        interceptPlacementReads(pageId, async (call) => {
          if (call === 1) {
            throw new Error('transient failure');
          }
          if (call === 2) {
            secondAttemptStarted.resolve();
            await secondAttemptMayFinish.promise;
          }
        });
        const id = await issuePlacePages([pageId]);
        const watcher = createVaultInstructionWatcher({ sleep: noWait });

        const starting = watcher.start();
        try {
          await withinTimeout(
            secondAttemptStarted.promise,
            'the second attempt',
          );
          // A bound for a regression, not a wait: a fixed start() has resolved already.
          const first = await Promise.race([
            starting.then(() => 'start() resolved'),
            delay(500).then(() => 'start() still pending'),
          ]);
          expect(first).toBe('start() resolved');
          expect(await findInstruction(id)).toMatchObject({
            processedAt: null,
            abandonedAt: null,
          });
          expect(
            await readFileAtHead(namespace, 'background/page.md'),
          ).toBeNull();

          secondAttemptMayFinish.resolve();

          expect((await waitUntilSettled(id)).processedAt).not.toBeNull();
          expect(await readFileAtHead(namespace, 'background/page.md')).toBe(
            body('applied after start'),
          );
        } finally {
          secondAttemptMayFinish.resolve();
          await starting.catch(() => undefined);
          await watcher.stop();
        }
      });
    });

    it('leaves an instruction found pending at startup unprocessed and unattempted when stop() comes during its attempt', async () => {
      await inStoppedServer(async () => {
        const { pageId, namespace } = await seedOwnPage(
          '/stop/page',
          'never applied',
        );
        const attemptStarted = deferred();
        const attemptMayFail = deferred();
        interceptPlacementReads(pageId, async () => {
          attemptStarted.resolve();
          await attemptMayFail.promise;
          throw new Error('transient failure');
        });
        const id = await issuePlacePages([pageId]);
        const watcher = createVaultInstructionWatcher({ sleep: noWait });

        const starting = watcher.start();
        try {
          await withinTimeout(attemptStarted.promise, 'the first attempt');
          await withinTimeout(starting, 'start()');

          const stopping = watcher.stop();
          attemptMayFail.resolve();
          await withinTimeout(stopping, 'stop()');

          expect(await findInstruction(id)).toMatchObject({
            processedAt: null,
            abandonedAt: null,
            attempts: 0,
            lastError: null,
          });
          expect(await readFileAtHead(namespace, 'stop/page.md')).toBeNull();
        } finally {
          attemptMayFail.resolve();
          await starting.catch(() => undefined);
          await watcher.stop();
        }
      });
    });
  },
);
