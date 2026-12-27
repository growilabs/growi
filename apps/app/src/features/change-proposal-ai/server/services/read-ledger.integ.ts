import mongoose from 'mongoose';

import { up as createIndexes } from '~/migrations/20261209120000-add-change-proposal-ai-indexes';
import { prisma } from '~/utils/prisma';

import { MAX_LEDGER_ENTRIES } from '../models/chat-read-ledger';
import {
  deleteLedger,
  loadLedger,
  markIncompleteIfExists,
  type ReadEntry,
  recordReads,
  startLedger,
} from './read-ledger';

const newObjectId = (): string => new mongoose.Types.ObjectId().toString();

// Fixtures are scoped to threads minted here, so cleanup never touches documents
// another integration file created in the same per-worker database.
const threadIds: string[] = [];
const newThread = (): string => {
  const id = `thread-${newObjectId()}`;
  threadIds.push(id);
  return id;
};

const entry = (
  pageId = newObjectId(),
  via: ReadEntry['via'] = 'search',
): ReadEntry => ({ pageId, path: `/ai-integ/${pageId}`, via });

const runStartedAt = new Date('2026-12-09T10:00:00Z');
const createdBeforeRun = new Date('2026-12-09T09:00:00Z');

const startNewThread = (threadId: string) =>
  startLedger({
    threadId,
    requesterId: newObjectId(),
    threadCreatedAt: runStartedAt,
    runStartedAt,
  });

describe('ReadLedger service', () => {
  beforeAll(async () => {
    // Locally (MongoMemoryServer) no migration runs; in CI this is a no-op.
    await createIndexes(mongoose.connection.db);
  });

  afterAll(async () => {
    await prisma.aichatreadledgers.deleteMany({
      where: { threadId: { in: threadIds } },
    });
  });

  describe('startLedger', () => {
    it('starts a complete, empty ledger for a thread created by this run', async () => {
      const threadId = newThread();

      await startNewThread(threadId);

      expect(await loadLedger(threadId)).toStrictEqual({
        entries: [],
        isComplete: true,
      });
    });

    it('starts the ledger as incomplete for a thread created before this run', async () => {
      const threadId = newThread();

      await startLedger({
        threadId,
        requesterId: newObjectId(),
        threadCreatedAt: createdBeforeRun,
        runStartedAt,
      });

      expect(await loadLedger(threadId)).toStrictEqual({
        entries: [],
        isComplete: false,
      });
    });

    it('leaves an existing ledger as it is on a later run of the same thread', async () => {
      const threadId = newThread();
      await startNewThread(threadId);
      const read = entry();
      await recordReads(threadId, [read]);

      await startLedger({
        threadId,
        requesterId: newObjectId(),
        threadCreatedAt: createdBeforeRun,
        runStartedAt,
      });

      expect(await loadLedger(threadId)).toStrictEqual({
        entries: [read],
        isComplete: true,
      });
    });
  });

  describe('recordReads', () => {
    it('adds read pages without duplicating a page already recorded', async () => {
      const threadId = newThread();
      await startNewThread(threadId);
      const first = entry(newObjectId(), 'search');
      const second = entry();

      expect(
        await recordReads(threadId, [
          first,
          { ...first, via: 'content' },
          second,
        ]),
      ).toStrictEqual({ ok: true });
      expect(
        await recordReads(threadId, [{ ...first, via: 'content' }]),
      ).toStrictEqual({ ok: true });

      expect(await loadLedger(threadId)).toStrictEqual({
        entries: [first, second],
        isComplete: true,
      });
    });

    it('keeps pages up to the cap and marks the ledger incomplete past it', async () => {
      const threadId = newThread();
      await startNewThread(threadId);
      await recordReads(
        threadId,
        Array.from({ length: MAX_LEDGER_ENTRIES - 1 }, () => entry()),
      );
      const last = entry();
      const overflow = entry();

      expect(await recordReads(threadId, [last, overflow])).toStrictEqual({
        ok: true,
      });

      const ledger = await loadLedger(threadId);
      expect(ledger.entries).toHaveLength(MAX_LEDGER_ENTRIES);
      expect(ledger.entries.at(-1)).toStrictEqual(last);
      expect(ledger.entries).not.toContainEqual(overflow);
      expect(ledger.isComplete).toBe(false);
    });

    it('lands every page when many reads of one thread are recorded at once', async () => {
      const threadId = newThread();
      await startNewThread(threadId);
      const shared = entry();
      const batches = Array.from({ length: 10 }, () => [shared, entry()]);

      const results = await Promise.all(
        batches.map((reads) => recordReads(threadId, reads)),
      );

      expect(results).toStrictEqual(batches.map(() => ({ ok: true })));
      const ledger = await loadLedger(threadId);
      const expectedIds = [
        ...new Set(batches.flat().map((read) => read.pageId)),
      ].sort();
      expect(ledger.entries.map((read) => read.pageId).sort()).toStrictEqual(
        expectedIds,
      );
      expect(ledger.isComplete).toBe(true);
    });

    it('marks the ledger incomplete, keeping its pages, when the store refuses an append', async () => {
      const threadId = newThread();
      await startNewThread(threadId);
      const kept = entry();
      await recordReads(threadId, [kept]);

      // The store rejects a page id that is not an ObjectId
      expect(
        await recordReads(threadId, [entry(), entry('not-an-object-id')]),
      ).toStrictEqual({ ok: false });

      // A later run of the thread starts from this ledger
      expect(await loadLedger(threadId)).toStrictEqual({
        entries: [kept],
        isComplete: false,
      });
    });

    it('returns a failure when the thread has no ledger', async () => {
      expect(await recordReads(newThread(), [entry()])).toStrictEqual({
        ok: false,
      });
    });
  });

  describe('loadLedger', () => {
    it('treats a thread without a ledger as incomplete', async () => {
      expect(await loadLedger(newThread())).toStrictEqual({
        entries: [],
        isComplete: false,
      });
    });
  });

  describe('markIncompleteIfExists', () => {
    it('marks an existing ledger incomplete and keeps its pages', async () => {
      const threadId = newThread();
      await startNewThread(threadId);
      const read = entry();
      await recordReads(threadId, [read]);

      await markIncompleteIfExists(threadId);

      expect(await loadLedger(threadId)).toStrictEqual({
        entries: [read],
        isComplete: false,
      });
    });

    it('creates no ledger for a thread that has none', async () => {
      const threadId = newThread();

      await markIncompleteIfExists(threadId);

      expect(await recordReads(threadId, [entry()])).toStrictEqual({
        ok: false,
      });
    });
  });

  describe('deleteLedger', () => {
    it('deletes the ledger of a thread', async () => {
      const threadId = newThread();
      await startNewThread(threadId);
      await recordReads(threadId, [entry()]);

      await deleteLedger(threadId);

      expect(await recordReads(threadId, [entry()])).toStrictEqual({
        ok: false,
      });
    });
  });
});
