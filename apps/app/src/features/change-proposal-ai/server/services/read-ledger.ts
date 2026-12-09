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
  throw new Error('not implemented: startLedger');
};

export const recordReads = async (
  threadId: string,
  entries: readonly ReadEntry[],
): Promise<{ readonly ok: boolean }> => {
  throw new Error('not implemented: recordReads');
};

export const loadLedger = async (threadId: string): Promise<LedgerState> => {
  throw new Error('not implemented: loadLedger');
};

export const markIncompleteIfExists = async (
  threadId: string,
): Promise<void> => {
  throw new Error('not implemented: markIncompleteIfExists');
};

export const deleteLedger = async (threadId: string): Promise<void> => {
  throw new Error('not implemented: deleteLedger');
};
