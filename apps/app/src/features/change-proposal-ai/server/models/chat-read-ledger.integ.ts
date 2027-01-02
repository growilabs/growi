import mongoose from 'mongoose';

import { up as createIndexes } from '~/migrations/20261209120000-add-change-proposal-ai-indexes';
import { prisma } from '~/utils/prisma';

import { MAX_LEDGER_ENTRIES } from './chat-read-ledger';

const CONCURRENCY = 12;

const newObjectId = (): string => new mongoose.Types.ObjectId().toString();

// Fixtures are scoped to threads minted here, so cleanup never touches documents
// another integration file created in the same per-worker database.
const threadIds: string[] = [];
const newThread = (): string => {
  const id = `thread-${newObjectId()}`;
  threadIds.push(id);
  return id;
};

const entry = (pageId = newObjectId(), via: 'search' | 'content' = 'search') =>
  ({ pageId, path: `/ai-integ/${pageId}`, via }) as const;

const start = (threadId: string, isIncomplete = false) =>
  prisma.aichatreadledgers.startLedger({
    threadId,
    requesterId: newObjectId(),
    isIncomplete,
  });

describe('ChatReadLedger model (Prisma extension)', () => {
  beforeAll(async () => {
    // Locally (MongoMemoryServer) no migration runs; in CI this is a no-op.
    await createIndexes(mongoose.connection.db);
  });

  afterAll(async () => {
    await prisma.aichatreadledgers.deleteMany({
      where: { threadId: { in: threadIds } },
    });
  });

  it('starts a ledger once; a second start leaves the first in place', async () => {
    const threadId = newThread();
    await start(threadId);
    await prisma.aichatreadledgers.appendLedgerEntries(threadId, [entry()]);

    await start(threadId, true);

    const ledger = await prisma.aichatreadledgers.loadLedger(threadId);
    expect(ledger?.isIncomplete).toBe(false);
    expect(ledger?.entries).toHaveLength(1);
  });

  it('appends pages without duplicating one already recorded, keeping the first read', async () => {
    const threadId = newThread();
    await start(threadId);
    const pageId = newObjectId();

    expect(
      await prisma.aichatreadledgers.appendLedgerEntries(threadId, [
        entry(pageId, 'search'),
        entry(pageId, 'content'),
      ]),
    ).toStrictEqual({ ok: true });
    expect(
      await prisma.aichatreadledgers.appendLedgerEntries(threadId, [
        entry(pageId, 'content'),
      ]),
    ).toStrictEqual({ ok: true });

    const ledger = await prisma.aichatreadledgers.loadLedger(threadId);
    expect(ledger?.entries.map((e) => [e.pageId, e.via])).toStrictEqual([
      [pageId, 'search'],
    ]);
    expect(ledger?.entries[0]?.firstReadAt).toBeInstanceOf(Date);
  });

  it('reports a failed append when the thread has no ledger', async () => {
    expect(
      await prisma.aichatreadledgers.appendLedgerEntries(newThread(), [
        entry(),
      ]),
    ).toStrictEqual({ ok: false });
  });

  it('does not duplicate pages when many appends to one ledger run at once', async () => {
    const threadId = newThread();
    await start(threadId);
    const shared = entry();
    const batches = Array.from({ length: CONCURRENCY }, () => [
      shared,
      entry(),
    ]);

    const results = await Promise.all(
      batches.map((batch) =>
        prisma.aichatreadledgers.appendLedgerEntries(threadId, batch),
      ),
    );

    const ledger = await prisma.aichatreadledgers.loadLedger(threadId);
    const stored = ledger?.entries.map((e) => e.pageId) ?? [];
    expect(new Set(stored).size).toBe(stored.length);
    // every append that reported success is in the ledger
    const expected = batches
      .filter((_, i) => results[i]?.ok)
      .flatMap((batch) => batch.map((e) => e.pageId));
    expect(stored).toEqual(expect.arrayContaining(expected));
    expect(results.some((r) => r.ok)).toBe(true);
  });

  it('stops at the cap and marks the ledger incomplete when many appends run at once', async () => {
    const threadId = newThread();
    await start(threadId);
    await prisma.aichatreadledgers.appendLedgerEntries(
      threadId,
      Array.from({ length: MAX_LEDGER_ENTRIES - 5 }, () => entry()),
    );

    await Promise.all(
      Array.from({ length: CONCURRENCY }, () =>
        prisma.aichatreadledgers.appendLedgerEntries(threadId, [
          entry(),
          entry(),
        ]),
      ),
    );

    const ledger = await prisma.aichatreadledgers.loadLedger(threadId);
    const stored = ledger?.entries.map((e) => e.pageId) ?? [];
    expect(stored.length).toBeLessThanOrEqual(MAX_LEDGER_ENTRIES);
    expect(new Set(stored).size).toBe(stored.length);
    expect(ledger?.isIncomplete).toBe(true);
  });

  it('moves updatedAt forward after an append', async () => {
    const threadId = newThread();
    await start(threadId);
    const before = await prisma.aichatreadledgers.loadLedger(threadId);
    // updatedAt has millisecond precision
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });

    await prisma.aichatreadledgers.appendLedgerEntries(threadId, [entry()]);

    const after = await prisma.aichatreadledgers.loadLedger(threadId);
    expect(after?.updatedAt.getTime()).toBeGreaterThan(
      before?.updatedAt.getTime() ?? Number.POSITIVE_INFINITY,
    );
  });

  it('marks an existing ledger incomplete and creates none for a thread without one', async () => {
    const threadId = newThread();
    await start(threadId);
    const missing = newThread();

    await prisma.aichatreadledgers.markLedgerIncompleteIfExists(threadId);
    await prisma.aichatreadledgers.markLedgerIncompleteIfExists(missing);

    expect(
      (await prisma.aichatreadledgers.loadLedger(threadId))?.isIncomplete,
    ).toBe(true);
    expect(await prisma.aichatreadledgers.loadLedger(missing)).toBeNull();
  });

  it('deletes the ledger of a thread', async () => {
    const threadId = newThread();
    await start(threadId);

    await prisma.aichatreadledgers.deleteLedger(threadId);

    expect(await prisma.aichatreadledgers.loadLedger(threadId)).toBeNull();
  });
});
