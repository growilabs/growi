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

// The model retries a lost v-conditioned update; this layer only turns any error into a failure
export const recordReads = async (
  threadId: string,
  entries: readonly ReadEntry[],
): Promise<{ readonly ok: boolean }> => {
  try {
    return await prisma.aichatreadledgers.appendLedgerEntries(
      threadId,
      entries,
    );
  } catch (err) {
    logger.error(
      `Failed to record reads in the ledger of thread ${threadId}`,
      err,
    );
    return { ok: false };
  }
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
