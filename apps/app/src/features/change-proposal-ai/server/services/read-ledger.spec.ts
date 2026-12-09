const appendLedgerEntries = vi.hoisted(() => vi.fn());

vi.mock('~/utils/prisma', () => ({
  prisma: { aichatreadledgers: { appendLedgerEntries } },
}));

import { recordReads } from './read-ledger';

describe('recordReads', () => {
  it('returns a failure instead of throwing when the store fails', async () => {
    appendLedgerEntries.mockRejectedValueOnce(new Error('connection lost'));

    await expect(
      recordReads('thread-1', [
        { pageId: 'page-1', path: '/a', via: 'search' },
      ]),
    ).resolves.toStrictEqual({ ok: false });
  });
});
