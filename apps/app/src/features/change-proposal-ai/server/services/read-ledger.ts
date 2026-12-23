import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

const logger = loggerFactory(
  'growi:features:change-proposal-ai:services:read-ledger',
);

export type ReadEntry = {
  readonly pageId: string;
  readonly path: string;
  readonly via: 'search' | 'content';
};

export type LedgerState = {
  readonly entries: readonly ReadEntry[];
  readonly isComplete: boolean;
};

export const startLedger = async (args: {
  readonly threadId: string;
  readonly requesterId: string;
  readonly threadCreatedAt: Date;
  readonly runStartedAt: Date;
}): Promise<void> => {
  // A thread older than this run may hold reads from before recording began (requirement 5.6)
  await prisma.aichatreadledgers.startLedger({
    threadId: args.threadId,
    requesterId: args.requesterId,
    isIncomplete: args.threadCreatedAt < args.runStartedAt,
  });
};

// Prisma errors can echo query arguments (page ids and paths); log only their kind.
const errorKind = (err: unknown): string =>
  err instanceof Error
    ? `${err.name}${'code' in err ? ` ${String(err.code)}` : ''}`
    : typeof err;

const appendOrMarkIncomplete = async (
  threadId: string,
  entries: readonly ReadEntry[],
): Promise<{ readonly ok: boolean }> => {
  try {
    const result = await prisma.aichatreadledgers.appendLedgerEntries(
      threadId,
      entries,
    );
    if (result.ok) {
      return result;
    }
  } catch (err) {
    logger.error(
      `Failed to record reads in the ledger of thread ${threadId}: ${errorKind(err)}`,
    );
  }
  // The ledger itself keeps the gap, so later runs of the thread see it too (requirement 5.6)
  try {
    await prisma.aichatreadledgers.markLedgerIncompleteIfExists(threadId);
  } catch (err) {
    logger.error(
      `Failed to mark the read ledger of thread ${threadId} incomplete: ${errorKind(err)}`,
    );
  }
  return { ok: false };
};

// Appends to one thread run one at a time, so the parallel read tools of one step do
// not use up each other's v-conditioned retries. This assumes a thread's run is served
// by one process; across processes the model's retry is what remains.
const appendQueues = new Map<string, Promise<{ readonly ok: boolean }>>();

export const recordReads = (
  threadId: string,
  entries: readonly ReadEntry[],
): Promise<{ readonly ok: boolean }> => {
  const previous = appendQueues.get(threadId) ?? Promise.resolve();
  const current = previous.then(() =>
    appendOrMarkIncomplete(threadId, entries),
  );
  appendQueues.set(threadId, current);
  return current.finally(() => {
    if (appendQueues.get(threadId) === current) {
      appendQueues.delete(threadId);
    }
  });
};

export const loadLedger = async (threadId: string): Promise<LedgerState> => {
  const ledger = await prisma.aichatreadledgers.loadLedger(threadId);
  // Without a ledger the reads of this thread are unknown, so they count as incomplete
  if (ledger == null) {
    return { entries: [], isComplete: false };
  }
  return {
    entries: ledger.entries.map(({ pageId, path, via }) => ({
      pageId,
      path,
      via,
    })),
    isComplete: !ledger.isIncomplete,
  };
};

export const markIncompleteIfExists = async (
  threadId: string,
): Promise<void> => {
  await prisma.aichatreadledgers.markLedgerIncompleteIfExists(threadId);
};

export const deleteLedger = async (threadId: string): Promise<void> => {
  await prisma.aichatreadledgers.deleteLedger(threadId);
};
