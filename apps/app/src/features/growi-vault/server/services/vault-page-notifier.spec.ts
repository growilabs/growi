import { EventEmitter } from 'node:events';
import { VAULT_PLACEMENT_BATCH_SIZE } from '@growi/core/dist/interfaces/vault';

import { createVaultPageNotifier } from './vault-page-notifier';

vi.mock('~/utils/logger', () => ({
  default: () => ({
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
  }),
}));

const ids = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => `id${i}`);

const pageDoc = (id: string) => ({ _id: { toString: () => id } });

const setup = (write = vi.fn().mockResolvedValue(true)) => {
  const pageEvent = new EventEmitter();
  const notifier = createVaultPageNotifier({
    pageEvent,
    writeInstruction: write,
  });
  notifier.start();
  return { pageEvent, notifier, write };
};

describe('createVaultPageNotifier', () => {
  describe.each([
    ['create', [pageDoc('p1'), {}]],
    ['update', [pageDoc('p1'), {}, {}]],
    ['delete', [pageDoc('p1'), pageDoc('p1'), {}]],
    ['deleteCompletely', [pageDoc('p1'), {}]],
    ['revert', [pageDoc('t1'), pageDoc('p1'), {}]],
    [
      'rename',
      [{ page: pageDoc('p1'), oldPath: '/a', newPath: '/b', user: {} }],
    ],
  ])('single-page event %s', (eventName, args) => {
    it('writes place-pages with that page id', () => {
      const { pageEvent, write } = setup();
      pageEvent.emit(eventName, ...args);
      expect(write).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith({
        op: 'place-pages',
        payload: { pageIds: ['p1'] },
      });
    });
  });

  it('revert falls back to the trashed page when the reverted page is null', () => {
    const { pageEvent, write } = setup();
    pageEvent.emit('revert', pageDoc('t1'), null, {});
    expect(write).toHaveBeenCalledWith({
      op: 'place-pages',
      payload: { pageIds: ['t1'] },
    });
  });

  it('writes nothing for a rename without a page', () => {
    const { pageEvent, write } = setup();
    pageEvent.emit('rename', {});
    pageEvent.emit('rename', undefined);
    expect(write).not.toHaveBeenCalled();
  });

  describe.each([
    'updateMany',
    'syncDescendantsDelete',
  ])('batch event %s', (eventName) => {
    it('writes place-pages with the batch page ids, deduped', () => {
      const { pageEvent, write } = setup();
      pageEvent.emit(
        eventName,
        [pageDoc('a'), pageDoc('b'), pageDoc('a')],
        {},
        {},
      );
      expect(write).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith({
        op: 'place-pages',
        payload: { pageIds: ['a', 'b'] },
      });
    });

    it('writes nothing for an empty or missing batch', () => {
      const { pageEvent, write } = setup();
      pageEvent.emit(eventName, [], {});
      pageEvent.emit(eventName, null, {});
      expect(write).not.toHaveBeenCalled();
    });
  });

  it('splits page ids into chunks of the placement batch size', () => {
    expect(VAULT_PLACEMENT_BATCH_SIZE).toBe(500);
    const { pageEvent, write } = setup();
    pageEvent.emit('pagesWrittenInBulk', { pageIds: ids(1201) });
    const sizes = write.mock.calls.map(
      ([instruction]) => instruction.payload.pageIds.length,
    );
    expect(sizes).toEqual([500, 500, 201]);
    for (const [instruction] of write.mock.calls) {
      expect(instruction.op).toBe('place-pages');
    }
  });

  it('writes a subtree reconcile with a fresh runId for pagesWrittenInBulk with subtreePath', () => {
    const { pageEvent, write } = setup();
    pageEvent.emit('pagesWrittenInBulk', { subtreePath: '/a/b' });
    pageEvent.emit('pagesWrittenInBulk', { subtreePath: '/a/b' });
    expect(write).toHaveBeenCalledTimes(2);
    const [first, second] = write.mock.calls.map(([i]) => i);
    expect(first).toEqual({
      op: 'reconcile',
      payload: {
        runId: expect.any(String),
        scope: { kind: 'subtree', pagePath: '/a/b' },
        maxPages: null,
      },
    });
    expect(first.payload.runId).not.toBe('');
    expect(first.payload.runId).not.toBe(second.payload.runId);
  });

  it('does not subscribe to syncDescendantsUpdate', () => {
    const { pageEvent, write } = setup();
    pageEvent.emit('syncDescendantsUpdate', pageDoc('p1'), {});
    expect(write).not.toHaveBeenCalled();
    expect(pageEvent.listenerCount('syncDescendantsUpdate')).toBe(0);
  });

  it('logs a rejected write without throwing or leaving an unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const { pageEvent } = setup(
        vi.fn().mockRejectedValue(new Error('write failed')),
      );
      expect(() => pageEvent.emit('create', pageDoc('p1'), {})).not.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('does not let a synchronously throwing write reach the emitter', () => {
    const { pageEvent } = setup(
      vi.fn().mockImplementation(() => {
        throw new Error('sync boom');
      }),
    );
    expect(() => pageEvent.emit('create', pageDoc('p1'), {})).not.toThrow();
  });

  it('stop() unsubscribes every listener', () => {
    const { pageEvent, notifier, write } = setup();
    notifier.stop();
    pageEvent.emit('create', pageDoc('p1'), {});
    pageEvent.emit('pagesWrittenInBulk', { pageIds: ['a'] });
    expect(write).not.toHaveBeenCalled();
    expect(pageEvent.eventNames()).toEqual([]);
  });

  it('start() twice does not double-subscribe', () => {
    const { pageEvent, notifier, write } = setup();
    notifier.start();
    pageEvent.emit('create', pageDoc('p1'), {});
    expect(write).toHaveBeenCalledTimes(1);
  });
});
