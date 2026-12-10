const { appendLedgerEntries, markLedgerIncompleteIfExists } = vi.hoisted(
  () => ({
    appendLedgerEntries: vi.fn(),
    markLedgerIncompleteIfExists: vi.fn(),
  }),
);

vi.mock('~/utils/prisma', () => ({
  prisma: {
    aichatreadledgers: { appendLedgerEntries, markLedgerIncompleteIfExists },
  },
}));

import { recordReads } from './read-ledger';

const reads = [{ pageId: 'page-1', path: '/a', via: 'search' }] as const;

describe('recordReads', () => {
  beforeEach(() => {
    appendLedgerEntries.mockReset();
    markLedgerIncompleteIfExists.mockReset();
  });

  it.each([
    {
      name: 'gives up',
      fail: () => appendLedgerEntries.mockResolvedValueOnce({ ok: false }),
    },
    {
      name: 'throws',
      fail: () =>
        appendLedgerEntries.mockRejectedValueOnce(new Error('connection lost')),
    },
  ])('marks the ledger incomplete and returns a failure when the append $name', async ({
    fail,
  }) => {
    fail();

    await expect(recordReads('thread-1', reads)).resolves.toStrictEqual({
      ok: false,
    });
    expect(markLedgerIncompleteIfExists).toHaveBeenCalledWith('thread-1');
  });

  it('still returns a failure instead of throwing when marking the ledger fails too', async () => {
    appendLedgerEntries.mockRejectedValueOnce(new Error('connection lost'));
    markLedgerIncompleteIfExists.mockRejectedValueOnce(
      new Error('connection lost'),
    );

    await expect(recordReads('thread-1', reads)).resolves.toStrictEqual({
      ok: false,
    });
  });

  it('runs the appends of one thread one at a time, in call order', async () => {
    const order: string[] = [];
    let releaseFirst = (): void => undefined;
    appendLedgerEntries
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            order.push('first started');
            releaseFirst = () => {
              order.push('first finished');
              resolve({ ok: true });
            };
          }),
      )
      .mockImplementationOnce(() => {
        order.push('second started');
        return Promise.resolve({ ok: true });
      });

    const first = recordReads('thread-1', reads);
    const second = recordReads('thread-1', reads);
    await vi.waitFor(() => expect(order).toEqual(['first started']));
    releaseFirst();

    await expect(Promise.all([first, second])).resolves.toStrictEqual([
      { ok: true },
      { ok: true },
    ]);
    expect(order).toEqual([
      'first started',
      'first finished',
      'second started',
    ]);
  });
});
