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

import fs from 'node:fs';
import type { Logger } from '@growi/logger';
import git from 'isomorphic-git';
import mongoose from 'mongoose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockProxy } from 'vitest-mock-extended';

import { RevisionModel } from '../models/revision.js';
import {
  type VaultChangeStream,
  VaultInstructionModel,
} from '../models/vault-instruction.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import {
  createVaultInstructionWatcher,
  type VaultInstructionWatcher,
  type VaultInstructionWatcherOptions,
} from '../services/vault-instruction-watcher.js';
import { getRepoPath, readRef } from '../services/vault-repo-storage.js';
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

type Sleep = NonNullable<VaultInstructionWatcherOptions['sleep']>;

const ERROR_BREAKAGE =
  'vault-instruction-watcher: change stream error; reconnecting';
const CLOSE_BREAKAGE =
  'vault-instruction-watcher: change stream closed unexpectedly; reconnecting';
const RECONNECT_FAILED =
  'vault-instruction-watcher: reconnecting failed; retrying until it succeeds';

// Marks the revisions this file inserts, so cleanup leaves other files' data alone.
const REVISION_BODY_PREFIX = 'watcher-reconnect-integ body ';

const WAIT_TIMEOUT_MS = 3_000;
// stop() aborts the wait between attempts, so it should finish almost at once.
const STOP_TIMEOUT_MS = 1_000;

const noWait: Sleep = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

type Deferred = {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
};

function deferred(): Deferred {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Resolves once `condition` holds; fails after WAIT_TIMEOUT_MS naming what it waited for. */
async function waitUntil(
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

async function withinTimeout<T>(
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

function uniqueNamespace(label: string): string {
  return `ns-${label}-${new mongoose.Types.ObjectId().toHexString()}`;
}

async function deleteOwnRevisions(): Promise<void> {
  await RevisionModel.collection.deleteMany({
    body: { $regex: `^${REVISION_BODY_PREFIX}` },
  });
}

async function storedResumeToken(): Promise<unknown> {
  return (await VaultSyncStateModel.getSingleton())?.resumeToken ?? null;
}

/** Inserts a revision and returns its id; its body is REVISION_BODY_PREFIX + label. */
async function insertRevision(label: string): Promise<string> {
  const _id = new mongoose.Types.ObjectId();
  await RevisionModel.collection.insertOne({
    _id,
    body: `${REVISION_BODY_PREFIX}${label}`,
  });
  return _id.toHexString();
}

async function issueInstruction(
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

function issueUpsert(
  namespace: string,
  pagePath: string,
  revisionId: string,
  pageId: string = new mongoose.Types.ObjectId().toHexString(),
): Promise<mongoose.Types.ObjectId> {
  return issueInstruction('upsert', {
    namespace,
    pageId,
    pagePath,
    revisionId,
  });
}

function findInstruction(
  id: mongoose.Types.ObjectId,
): Promise<Record<string, unknown> | null> {
  return VaultInstructionModel.collection.findOne({ _id: id });
}

/** Resolves with the document once the instruction is processed or abandoned. */
async function waitUntilSettled(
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
async function readFileAtHead(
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

async function runWatcher(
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
