/**
 * VaultInstructionWatcher reconnecting after its change stream breaks, with
 * the real processor, the real namespace builder, a real bare repository and
 * a real MongoDB.
 *
 * The stream is broken the two ways research.md measured ("指示を受け取る接続
 * のエラー"): the server kills its cursor ('close' only), or it is opened from
 * an unusable resume token ('close' and 'error'). These tests are also the
 * re-check that design.md's Revalidation Triggers ask for on a driver upgrade.
 *
 * Each test runs its own watcher while this worker's in-process server is
 * stopped. Kept apart from vault-instruction-watcher.integ.ts because it reads
 * the watcher's own logger, which needs @growi/logger mocked by name.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import type { Logger } from '@growi/logger';
import mongoose from 'mongoose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockProxy } from 'vitest-mock-extended';

import { RevisionModel } from '../models/revision.js';
import {
  type VaultChangeStream,
  VaultInstructionModel,
} from '../models/vault-instruction.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import { createVaultInstructionWatcher } from '../services/vault-instruction-watcher.js';
import {
  deferred,
  issueInstruction,
  issueUpsert,
  noWait,
  readFileAtHead,
  revisionFixtures,
  runWatcher,
  type Sleep,
  uniqueNamespace,
  waitUntil,
  waitUntilSettled,
  withinTimeout,
} from './setup/instruction-integ-helpers.js';
import { withServerStopped } from './setup/with-server-stopped.js';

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

const ERROR_BREAKAGE =
  'vault-instruction-watcher: change stream error; reconnecting';
const CLOSE_BREAKAGE =
  'vault-instruction-watcher: change stream closed unexpectedly; reconnecting';
const RECONNECT_FAILED =
  'vault-instruction-watcher: reconnecting failed; retrying until it succeeds';

const REVISION_BODY_PREFIX = 'watcher-reconnect-integ body ';
const { insertRevision, deleteOwnRevisions } =
  revisionFixtures(REVISION_BODY_PREFIX);

// stop() aborts the wait between attempts, so it should finish almost at once.
const STOP_TIMEOUT_MS = 1_000;

function watcherLogger(): MockProxy<Logger> {
  const logger = loggers.get('growi:vault-manager:vault-instruction-watcher');
  if (logger == null) {
    throw new Error('the watcher logger was never created');
  }
  return logger;
}

function errorLogs(message: string): unknown[][] {
  return watcherLogger().error.mock.calls.filter(([, m]) => m === message);
}

function breakageLogs(): unknown[][] {
  return watcherLogger().error.mock.calls.filter(
    ([, m]) => m === ERROR_BREAKAGE || m === CLOSE_BREAKAGE,
  );
}

async function storedResumeToken(): Promise<unknown> {
  return (await VaultSyncStateModel.getSingleton())?.resumeToken ?? null;
}

/** Every stream the watcher opens, oldest first. */
function captureStreams(): VaultChangeStream[] {
  const streams: VaultChangeStream[] = [];
  const watchInserts = VaultInstructionModel.watchInserts.bind(
    VaultInstructionModel,
  );
  vi.spyOn(VaultInstructionModel, 'watchInserts').mockImplementation(
    (start) => {
      const stream = watchInserts(start);
      streams.push(stream);
      return stream;
    },
  );
  return streams;
}

/** The stream's server-side cursor id, once the server has opened it. */
function cursorIdOf(
  stream: VaultChangeStream,
): InstanceType<typeof mongoose.mongo.Long> | null {
  // ChangeStream.cursor is left out of the driver's typings.
  const id: unknown = Reflect.get(Reflect.get(stream, 'cursor'), 'id');
  return id instanceof mongoose.mongo.Long && !id.isZero() ? id : null;
}

/** Kills the stream's cursor on the server: the 'close'-only breakage. */
async function killCursorOf(stream: VaultChangeStream): Promise<void> {
  await waitUntil(
    () => cursorIdOf(stream) != null,
    'the change stream cursor to open',
  );
  const reply = await mongoose.connection.db?.command({
    killCursors: VaultInstructionModel.collection.collectionName,
    cursors: [cursorIdOf(stream)],
  });
  expect(reply?.cursorsKilled).toHaveLength(1);
}

type HeldRead = {
  readonly revisionId: string;
  readonly reading: Promise<void>;
  /** Idempotent; call it in `finally` too, or a failing test leaves stop() waiting. */
  readonly release: () => void;
};

/** Holds every read of `revisionId` until `release`; `reading` resolves once one has started. */
function holdRevisionRead(revisionId: string): HeldRead {
  const reading = deferred();
  const released = deferred();
  const read = RevisionModel.findBodyById.bind(RevisionModel);
  vi.spyOn(RevisionModel, 'findBodyById').mockImplementation(async (id) => {
    if (id === revisionId) {
      reading.resolve();
      await released.promise;
    }
    return read(id);
  });
  return {
    revisionId,
    reading: reading.promise,
    release: released.resolve,
  };
}

/**
 * Issues an instruction whose revision read is held, and once the watcher is
 * applying it, kills the cursor of `stream` and waits until the watcher has
 * logged the breakage. The reconnect then waits for `held.release()`.
 */
async function breakStreamDuringAnInstruction(
  held: HeldRead,
  stream: () => VaultChangeStream,
): Promise<void> {
  await issueUpsert(
    uniqueNamespace('in-progress'),
    '/in-progress',
    held.revisionId,
  );
  await withinTimeout(held.reading, 'the instruction in progress');
  await killCursorOf(stream());
  await waitUntil(
    () => breakageLogs().length > 0,
    'the watcher to log the breakage',
  );
}

function inStoppedServer(scenario: () => Promise<void>): Promise<void> {
  return withServerStopped(
    async () => {
      await VaultSyncStateModel.clearResumeToken();
      await scenario();
    },
    { cleanup: deleteOwnRevisions },
  );
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'VaultInstructionWatcher reconnecting',
  () => {
    beforeEach(() => {
      watcherLogger().error.mockClear();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('reconnects after the server kills its cursor and applies, in issue order, an update issued while broken and one issued after', async () => {
      await inStoppedServer(async () => {
        const namespace = uniqueNamespace('killed');
        const pageId = new mongoose.Types.ObjectId().toHexString();
        const revision1 = await insertRevision('issued while broken');
        const revision2 = await insertRevision('issued after reconnecting');
        const held = holdRevisionRead(await insertRevision('in progress'));
        const streams = captureStreams();

        await runWatcher({ sleep: noWait }, async () => {
          try {
            await breakStreamDuringAnInstruction(held, () => streams[0]);
            const whileBroken = await issueUpsert(
              namespace,
              '/killed/page',
              revision1,
              pageId,
            );
            held.release();
            expect(
              (await waitUntilSettled(whileBroken)).processedAt,
            ).not.toBeNull();

            const afterReconnecting = await issueUpsert(
              namespace,
              '/killed/page',
              revision2,
              pageId,
            );

            expect(
              (await waitUntilSettled(afterReconnecting)).processedAt,
            ).not.toBeNull();
            expect(await readFileAtHead(namespace, 'killed/page.md')).toBe(
              `${REVISION_BODY_PREFIX}issued after reconnecting`,
            );
            expect(streams).toHaveLength(2);
            // Close-only, no 'error': the driver behaviour design.md asks to re-check on upgrades.
            expect(breakageLogs()).toEqual([
              [expect.anything(), CLOSE_BREAKAGE],
            ]);
          } finally {
            held.release();
          }
        });
      });
    });

    it('recovers by itself from an unusable saved resume token and replaces it', async () => {
      await inStoppedServer(async () => {
        const namespace = uniqueNamespace('bad-token');
        const pageId = new mongoose.Types.ObjectId().toHexString();
        const drainedRevision = await insertRevision('drained at startup');
        const revision1 = await insertRevision('issued while broken');
        const revision2 = await insertRevision('issued after reconnecting');
        const unusable = { _data: 'deadbeef' };
        await VaultSyncStateModel.saveResumeToken(unusable);
        // Keeps the startup drain busy, so the reconnect has to wait for it.
        await issueUpsert(
          uniqueNamespace('drained'),
          '/drained',
          drainedRevision,
        );
        const { reading, release } = holdRevisionRead(drainedRevision);
        const watcher = createVaultInstructionWatcher({ sleep: noWait });

        const starting = watcher.start();
        try {
          await withinTimeout(reading, 'the startup drain');
          await waitUntil(
            () => breakageLogs().length > 0,
            'the watcher to log the breakage',
          );
          const whileBroken = await issueUpsert(
            namespace,
            '/bad-token/page',
            revision1,
            pageId,
          );
          release();
          await starting;
          expect(
            (await waitUntilSettled(whileBroken)).processedAt,
          ).not.toBeNull();
          const afterReconnecting = await issueUpsert(
            namespace,
            '/bad-token/page',
            revision2,
            pageId,
          );

          expect(
            (await waitUntilSettled(afterReconnecting)).processedAt,
          ).not.toBeNull();
          expect(await readFileAtHead(namespace, 'bad-token/page.md')).toBe(
            `${REVISION_BODY_PREFIX}issued after reconnecting`,
          );
          // Discarded before the reconnect's drain; null, or a newer token once one was saved.
          expect(await storedResumeToken()).not.toEqual(unusable);
          // The driver emits 'close' and 'error' here; whichever comes first is logged, once.
          expect(breakageLogs()).toHaveLength(1);
        } finally {
          release();
          await starting.catch(() => undefined);
          await watcher.stop();
        }
      });
    });

    it('applies an instruction once when both the drain after reconnecting and the new stream deliver it', async () => {
      await inStoppedServer(async () => {
        const namespace = uniqueNamespace('twice');
        const revision = await insertRevision('nested once');
        const held = holdRevisionRead(await insertRevision('in progress'));
        const streams = captureStreams();

        await runWatcher({ sleep: noWait }, async () => {
          try {
            await waitUntilSettled(
              await issueUpsert(namespace, '/a/x', revision),
            );
            await breakStreamDuringAnInstruction(held, () => streams[0]);
            // Issued after the token the in-progress instruction saves, so the new stream delivers it too.
            const rename = await issueInstruction('rename-prefix', {
              namespace,
              oldPrefix: '/a',
              newPrefix: '/a/b',
            });
            held.release();
            await waitUntilSettled(rename);
            // Stream events arrive in insertion order: once the sentinel is
            // settled, the new stream's copy of the rename has been handled too.
            await waitUntilSettled(
              await issueUpsert(
                uniqueNamespace('sentinel'),
                '/sentinel',
                revision,
              ),
            );

            expect(streams).toHaveLength(2);
            expect(await readFileAtHead(namespace, 'a/b/x.md')).toBe(
              `${REVISION_BODY_PREFIX}nested once`,
            );
            expect(await readFileAtHead(namespace, 'a/b/b/x.md')).toBeNull();
          } finally {
            held.release();
          }
        });
      });
    });

    it('stops while waiting between reconnect attempts', async () => {
      await inStoppedServer(async () => {
        const revision = await insertRevision('delivered before the breakage');
        const streams = captureStreams();
        const waiting = deferred();
        const waitUntilAborted: Sleep = (_ms, signal) => {
          waiting.resolve();
          return new Promise((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
        };
        const watcher = createVaultInstructionWatcher({
          sleep: waitUntilAborted,
        });
        await watcher.start();
        try {
          // A stream that delivered something reconnects at once, so the first wait is between attempts.
          await waitUntilSettled(
            await issueUpsert(
              uniqueNamespace('delivered'),
              '/delivered',
              revision,
            ),
          );
          const getSingleton = vi
            .spyOn(VaultSyncStateModel, 'getSingleton')
            .mockRejectedValue(new Error('sync state unavailable'));

          await killCursorOf(streams[0]);
          await withinTimeout(waiting.promise, 'the first reconnect attempt');

          await withinTimeout(watcher.stop(), 'stop()', STOP_TIMEOUT_MS);

          expect(getSingleton).toHaveBeenCalledTimes(1);
          expect(streams).toHaveLength(1);
          expect(errorLogs(RECONNECT_FAILED)).toEqual([
            [expect.objectContaining({ attempt: 1 }), RECONNECT_FAILED],
          ]);
        } finally {
          // The server boots again inside withServerStopped, before afterEach would restore this.
          vi.restoreAllMocks();
          // Already stopped unless the test failed; let that failure, not this one, be reported.
          await withinTimeout(
            watcher.stop(),
            'stop() after the test',
            STOP_TIMEOUT_MS,
          ).catch(() => undefined);
        }
      });
    });
  },
);
