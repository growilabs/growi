/**
 * VaultInstructionWatcher with the real processor, the real namespace builder,
 * a real bare repository and a real MongoDB: the order instructions reach the
 * Vault in when applying one of them fails for a while.
 *
 * Each test runs its own watcher while this worker's in-process server is
 * stopped, so it can choose how the watcher waits between retries. A
 * "restart" is that watcher's stop() followed by start().
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import fs from 'node:fs';
import git from 'isomorphic-git';
import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RevisionModel } from '../models/revision.js';
import { VaultInstructionModel } from '../models/vault-instruction.js';
import { VaultNamespaceStateModel } from '../models/vault-namespace-state.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import {
  createVaultInstructionWatcher,
  type VaultInstructionWatcher,
  type VaultInstructionWatcherOptions,
} from '../services/vault-instruction-watcher.js';
import { getRepoPath, readRef } from '../services/vault-repo-storage.js';
import { withServerStopped } from './setup/with-server-stopped.js';

type Sleep = NonNullable<VaultInstructionWatcherOptions['sleep']>;

const noWait: Sleep = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

const waitUntilAborted: Sleep = (_ms, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener('abort', () => resolve(), { once: true });
  });

// Marks the revisions this file inserts, so cleanup leaves other files' data alone.
const REVISION_BODY_PREFIX = 'watcher-integ body ';

const SETTLE_TIMEOUT_MS = 3_000;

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

function uniqueNamespace(label: string): string {
  return `ns-${label}-${new mongoose.Types.ObjectId().toHexString()}`;
}

async function deleteOwnRevisions(): Promise<void> {
  await RevisionModel.collection.deleteMany({
    body: { $regex: `^${REVISION_BODY_PREFIX}` },
  });
}

async function clearResumeToken(): Promise<void> {
  await VaultSyncStateModel.updateOne(
    { _id: 'singleton' },
    { $set: { resumeToken: null } },
    { upsert: true },
  );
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

/** Inserts a document as an older version left it: no abandonedAt field at all. */
async function insertLegacyInstruction(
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

/** Resolves once the instruction is processed or abandoned. */
async function waitUntilSettled(
  id: mongoose.Types.ObjectId,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  let doc = await findInstruction(id);
  while (doc?.processedAt == null && doc?.abandonedAt == null) {
    if (Date.now() > deadline) {
      throw new Error(
        `instruction ${id.toHexString()} was neither processed nor abandoned within ${SETTLE_TIMEOUT_MS} ms: ${JSON.stringify(doc)}`,
      );
    }
    // biome-ignore lint/performance/noAwaitInLoops: polling the document until the watcher settles it
    await delay(25);
    doc = await findInstruction(id);
  }
  return doc;
}

/**
 * Runs `onRead` before each read of `revisionId` (numbered from 1); a
 * rejection from it fails that read. Other revisions are read normally.
 */
function interceptRevisionReads(
  revisionId: string,
  onRead: (call: number) => Promise<void>,
): void {
  const read = RevisionModel.findBodyById.bind(RevisionModel);
  let calls = 0;
  vi.spyOn(RevisionModel, 'findBodyById').mockImplementation(async (id) => {
    if (id === revisionId) {
      calls += 1;
      await onRead(calls);
    }
    return read(id);
  });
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
      await clearResumeToken();
      await scenario();
    },
    { cleanup: deleteOwnRevisions },
  );
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'VaultInstructionWatcher with the real builder',
  () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('applies an update that succeeds on its third attempt before a later update of the same page, also after a restart', async () => {
      await inStoppedServer(async () => {
        const namespace = uniqueNamespace('order');
        const pageId = new mongoose.Types.ObjectId().toHexString();
        const revision1 = await insertRevision('revision 1');
        const revision2 = await insertRevision('revision 2');
        const firstAttemptFailed = deferred();
        const secondAttemptMayFail = deferred();
        interceptRevisionReads(revision1, async (call) => {
          if (call === 1) {
            firstAttemptFailed.resolve();
            throw new Error('transient failure 1');
          }
          if (call === 2) {
            await secondAttemptMayFail.promise;
            throw new Error('transient failure 2');
          }
        });

        await runWatcher({ sleep: noWait }, async (watcher) => {
          const first = await issueUpsert(
            namespace,
            '/order/page',
            revision1,
            pageId,
          );
          await firstAttemptFailed.promise;
          const second = await issueUpsert(
            namespace,
            '/order/page',
            revision2,
            pageId,
          );
          // Time for a watcher that does not wait for the retry to start the later update.
          await delay(300);
          secondAttemptMayFail.resolve();

          expect((await waitUntilSettled(second)).processedAt).not.toBeNull();
          const firstDoc = await findInstruction(first);
          expect(firstDoc?.processedAt).not.toBeNull();
          expect(firstDoc?.abandonedAt).toBeNull();
          expect(await readFileAtHead(namespace, 'order/page.md')).toBe(
            `${REVISION_BODY_PREFIX}revision 2`,
          );

          vi.restoreAllMocks();
          await watcher.stop();
          await watcher.start();

          expect(await readFileAtHead(namespace, 'order/page.md')).toBe(
            `${REVISION_BODY_PREFIX}revision 2`,
          );
        });
      });
    });

    it('abandons an update that never succeeds, applies the next update of the page, and does not replay the abandoned one after a restart', async () => {
      await inStoppedServer(async () => {
        const namespace = uniqueNamespace('abandon');
        const pageId = new mongoose.Types.ObjectId().toHexString();
        const failing = await insertRevision('never readable');
        const succeeding = await insertRevision('readable');
        interceptRevisionReads(failing, () =>
          Promise.reject(new Error('revision store unavailable')),
        );

        await runWatcher({ sleep: noWait }, async (watcher) => {
          const first = await issueUpsert(
            namespace,
            '/abandon/page',
            failing,
            pageId,
          );
          const second = await issueUpsert(
            namespace,
            '/abandon/page',
            succeeding,
            pageId,
          );

          expect((await waitUntilSettled(second)).processedAt).not.toBeNull();
          const abandoned = await findInstruction(first);
          expect(abandoned?.abandonedAt).not.toBeNull();
          expect(abandoned?.processedAt).toBeNull();
          expect(await readFileAtHead(namespace, 'abandon/page.md')).toBe(
            `${REVISION_BODY_PREFIX}readable`,
          );

          vi.restoreAllMocks();
          await watcher.stop();
          await watcher.start();

          expect(await readFileAtHead(namespace, 'abandon/page.md')).toBe(
            `${REVISION_BODY_PREFIX}readable`,
          );
          expect(await findInstruction(first)).toMatchObject({
            abandonedAt: abandoned?.abandonedAt,
            processedAt: null,
          });
        });
      });
    });

    it('leaves an instruction stopped during its retries unprocessed and unattempted, keeps the resume token, and processes it on the next start', async () => {
      await inStoppedServer(async () => {
        const namespace = uniqueNamespace('stop');
        const revision = await insertRevision('after stop');
        const firstAttemptFailed = deferred();
        interceptRevisionReads(revision, (call) => {
          if (call === 1) {
            firstAttemptFailed.resolve();
            return Promise.reject(new Error('transient failure'));
          }
          return Promise.resolve();
        });

        await runWatcher({ sleep: waitUntilAborted }, async (watcher) => {
          const id = await issueUpsert(namespace, '/stop/page', revision);
          await firstAttemptFailed.promise;

          await watcher.stop();

          expect(await findInstruction(id)).toMatchObject({
            processedAt: null,
            abandonedAt: null,
            attempts: 0,
            lastError: null,
          });
          expect(await storedResumeToken()).toBeNull();

          await watcher.start();

          const processed = await findInstruction(id);
          expect(processed?.processedAt).not.toBeNull();
          expect(processed?.abandonedAt).toBeNull();
          expect(await readFileAtHead(namespace, 'stop/page.md')).toBe(
            `${REVISION_BODY_PREFIX}after stop`,
          );
        });
      });
    });

    it('applies an instruction that both the startup drain and the change stream deliver only once', async () => {
      await inStoppedServer(async () => {
        const namespace = uniqueNamespace('twice');
        const revision = await insertRevision('nested once');

        await runWatcher({ sleep: noWait }, async (watcher) => {
          await waitUntilSettled(
            await issueUpsert(namespace, '/a/x', revision),
          );
          await watcher.stop();
          // Issued after the saved resume token, so the stream delivers it as well.
          const rename = await issueInstruction('rename-prefix', {
            namespace,
            oldPrefix: '/a',
            newPrefix: '/a/b',
          });

          await watcher.start();
          // Stream events arrive in insertion order: once the sentinel is
          // settled, the stream's copy of the rename has been handled too.
          const sentinel = await issueUpsert(
            uniqueNamespace('sentinel'),
            '/sentinel',
            revision,
          );
          await waitUntilSettled(sentinel);

          expect((await findInstruction(rename))?.processedAt).not.toBeNull();
          expect(await readFileAtHead(namespace, 'a/b/x.md')).toBe(
            `${REVISION_BODY_PREFIX}nested once`,
          );
          expect(await readFileAtHead(namespace, 'a/b/b/x.md')).toBeNull();
        });
      });
    });

    it('retries an instruction that fails during the startup drain before applying the next one', async () => {
      await inStoppedServer(async () => {
        const namespace = uniqueNamespace('drain');
        const pageId = new mongoose.Types.ObjectId().toHexString();
        const revision1 = await insertRevision('drained revision 1');
        const revision2 = await insertRevision('drained revision 2');
        interceptRevisionReads(revision1, (call) =>
          call <= 2
            ? Promise.reject(new Error(`transient failure ${call}`))
            : Promise.resolve(),
        );
        const first = await issueUpsert(
          namespace,
          '/drain/page',
          revision1,
          pageId,
        );
        const second = await issueUpsert(
          namespace,
          '/drain/page',
          revision2,
          pageId,
        );

        await runWatcher({ sleep: noWait }, async () => {
          expect((await findInstruction(first))?.processedAt).not.toBeNull();
          expect((await findInstruction(second))?.processedAt).not.toBeNull();
          expect(await readFileAtHead(namespace, 'drain/page.md')).toBe(
            `${REVISION_BODY_PREFIX}drained revision 2`,
          );
        });
      });
    });

    it('abandons an instruction that failed before this version without replaying it, and applies the others', async () => {
      await inStoppedServer(async () => {
        const namespace = uniqueNamespace('legacy');
        const oldRevision = await insertRevision('old failure');
        const newRevision = await insertRevision('fresh');
        const old = await insertLegacyInstruction(
          'upsert',
          {
            namespace,
            pageId: new mongoose.Types.ObjectId().toHexString(),
            pagePath: '/legacy/old',
            revisionId: oldRevision,
          },
          { attempts: 3, lastError: 'old failure' },
        );
        const fresh = await insertLegacyInstruction(
          'upsert',
          {
            namespace,
            pageId: new mongoose.Types.ObjectId().toHexString(),
            pagePath: '/legacy/fresh',
            revisionId: newRevision,
          },
          { attempts: 0, lastError: null },
        );

        await runWatcher({ sleep: noWait }, async () => {
          expect(await findInstruction(old)).toMatchObject({
            abandonedAt: expect.any(Date),
            processedAt: null,
            attempts: 3,
            lastError: 'old failure',
          });
          expect(await readFileAtHead(namespace, 'legacy/old.md')).toBeNull();
          const freshDoc = await findInstruction(fresh);
          expect(freshDoc?.processedAt).not.toBeNull();
          expect(freshDoc?.abandonedAt ?? null).toBeNull();
          expect(await readFileAtHead(namespace, 'legacy/fresh.md')).toBe(
            `${REVISION_BODY_PREFIX}fresh`,
          );
        });
      });
    });

    it('abandons an instruction of an unknown op placed directly in the collection and applies the one after it', async () => {
      await inStoppedServer(async () => {
        const namespace = uniqueNamespace('unknown-op');
        const revision = await insertRevision('after unknown op');
        const unknown = await issueInstruction('grant-change-prefix', {
          namespace,
          oldPrefix: '/a',
          newPrefix: '/b',
        });
        const next = await issueUpsert(namespace, '/unknown-op/page', revision);

        await runWatcher({ sleep: noWait }, async () => {
          expect(await findInstruction(unknown)).toMatchObject({
            abandonedAt: expect.any(Date),
            processedAt: null,
            attempts: 0,
            lastError: expect.stringContaining('grant-change-prefix'),
          });
          expect((await findInstruction(next))?.processedAt).not.toBeNull();
          expect(await readFileAtHead(namespace, 'unknown-op/page.md')).toBe(
            `${REVISION_BODY_PREFIX}after unknown op`,
          );
        });
      });
    });

    // Runs last: reset-all wipes every namespace this file wrote.
    it('applies nothing issued after a reset-all until the reset-all has succeeded', async () => {
      await inStoppedServer(async () => {
        const namespace = uniqueNamespace('reset');
        const before = await insertRevision('before reset');
        const after = await insertRevision('after reset');
        const wipe = VaultNamespaceStateModel.deleteAll.bind(
          VaultNamespaceStateModel,
        );

        await runWatcher({ sleep: noWait }, async () => {
          await waitUntilSettled(
            await issueUpsert(namespace, '/reset/before', before),
          );
          const firstAttemptFailed = deferred();
          const secondAttemptMayFail = deferred();
          let wipes = 0;
          vi.spyOn(VaultNamespaceStateModel, 'deleteAll').mockImplementation(
            async () => {
              wipes += 1;
              if (wipes === 1) {
                firstAttemptFailed.resolve();
                throw new Error('state store unavailable 1');
              }
              if (wipes === 2) {
                await secondAttemptMayFail.promise;
                throw new Error('state store unavailable 2');
              }
              await wipe();
            },
          );

          const reset = await issueInstruction('reset-all', {});
          await firstAttemptFailed.promise;
          const upsert = await issueUpsert(namespace, '/reset/after', after);
          // Time for a watcher that does not wait for the retry to start the upsert.
          await delay(300);

          expect((await findInstruction(upsert))?.processedAt).toBeNull();
          expect(await readFileAtHead(namespace, 'reset/after.md')).toBeNull();

          secondAttemptMayFail.resolve();

          expect((await waitUntilSettled(upsert)).processedAt).not.toBeNull();
          expect((await findInstruction(reset))?.processedAt).not.toBeNull();
          // Had the upsert run before the reset-all succeeded, the wipe would have removed it.
          expect(await readFileAtHead(namespace, 'reset/after.md')).toBe(
            `${REVISION_BODY_PREFIX}after reset`,
          );
          expect(await readFileAtHead(namespace, 'reset/before.md')).toBeNull();
        });
      });
    });
  },
);
