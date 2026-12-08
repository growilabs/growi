import { PageGrant } from '@growi/core';
import { mock } from 'vitest-mock-extended';

import type { PageUpdateManyEventExtras } from '~/server/events/page';

import {
  createVaultDescendantsRenameHandler,
  type RenamedDescendant,
} from './vault-descendants-rename-handler';
import type { VaultDispatcher } from './vault-dispatcher';
import type { VaultNamespaceMapper } from './vault-namespace-mapper';

const page = (
  path: string,
  { isEmpty, onlyMe = false }: { isEmpty?: boolean; onlyMe?: boolean } = {},
): RenamedDescendant => ({
  _id: { toString: () => `id:${path}` },
  path,
  grant: onlyMe ? PageGrant.GRANT_OWNER : PageGrant.GRANT_PUBLIC,
  grantedGroups: [],
  grantedUsers: [],
  isEmpty,
});

const setUp = () => {
  const dispatcher = mock<VaultDispatcher>({
    onPageRenamed: vi.fn().mockResolvedValue(undefined),
    onBulkOperation: vi.fn().mockResolvedValue([]),
    onPagesRelocated: vi.fn().mockResolvedValue(undefined),
  });
  const namespaceMapper = mock<VaultNamespaceMapper>({
    computePageNamespaces: vi.fn((p) => ({
      current: [p.grant === PageGrant.GRANT_OWNER ? 'only-me' : 'public'],
    })),
  });
  const handle = createVaultDescendantsRenameHandler(
    dispatcher,
    namespaceMapper,
  );
  const folderMoves = () =>
    dispatcher.onBulkOperation.mock.calls.map(([event]) => ({
      ...event,
      namespaces: [...event.namespaces].sort(),
    }));
  return { dispatcher, handle, folderMoves };
};

const resumed = (
  oldPagePathPrefix: string,
  newPagePathPrefix: string,
): PageUpdateManyEventExtras => ({
  scope: 'resumed-subtree',
  oldPagePathPrefix,
  newPagePathPrefix,
  operation: {},
});

describe('createVaultDescendantsRenameHandler', () => {
  describe('a resumed rename whose paths are not nested', () => {
    it('moves each namespace once and rewrites every batch at the new paths', async () => {
      const { dispatcher, handle, folderMoves } = setUp();
      const extras = resumed('/a', '/c');
      const x = page('/a/x');
      const y = page('/a/y', { onlyMe: true });
      const z = page('/a/z');
      const w = page('/a/y/w', { onlyMe: true });

      await handle([x, y], extras);
      await handle([z, w], extras);

      expect(folderMoves()).toEqual([
        {
          type: 'rename-prefix',
          namespaces: ['only-me', 'public'],
          oldPrefix: '/a',
          newPrefix: '/c',
        },
      ]);
      expect(dispatcher.onPagesRelocated.mock.calls).toEqual([
        [
          {
            pages: [
              { page: x, pagePath: '/c/x' },
              { page: y, pagePath: '/c/y' },
            ],
          },
        ],
        [
          {
            pages: [
              { page: z, pagePath: '/c/z' },
              { page: w, pagePath: '/c/y/w' },
            ],
          },
        ],
      ]);
      expect(dispatcher.onPageRenamed).not.toHaveBeenCalled();
    });

    it('moves the namespaces again for another resume', async () => {
      const { handle, folderMoves } = setUp();

      await handle([page('/a/x')], resumed('/a', '/c'));
      await handle([page('/a/y')], resumed('/a', '/c'));

      expect(folderMoves()).toHaveLength(2);
    });

    it('does not rewrite empty pages', async () => {
      const { dispatcher, handle } = setUp();
      const x = page('/a/x');

      await handle(
        [x, page('/a/empty', { isEmpty: true })],
        resumed('/a', '/c'),
      );

      expect(dispatcher.onPagesRelocated.mock.calls).toEqual([
        [{ pages: [{ page: x, pagePath: '/c/x' }] }],
      ]);
    });

    it('rewrites the batch even when moving its folders fails', async () => {
      const { dispatcher, handle } = setUp();
      dispatcher.onBulkOperation.mockRejectedValueOnce(new Error('boom'));
      const x = page('/a/x');

      await expect(handle([x], resumed('/a', '/c'))).resolves.toBeUndefined();

      expect(dispatcher.onPagesRelocated.mock.calls).toEqual([
        [{ pages: [{ page: x, pagePath: '/c/x' }] }],
      ]);
    });

    it.each([
      ['/a', '/ab'],
      ['/ab', '/a'],
    ])('treats %s -> %s, which only share a name prefix, as not nested', async (from, to) => {
      const { dispatcher, handle, folderMoves } = setUp();
      const x = page(`${from}/x`);

      await handle([x], resumed(from, to));

      expect(folderMoves()).toEqual([
        {
          type: 'rename-prefix',
          namespaces: ['public'],
          oldPrefix: from,
          newPrefix: to,
        },
      ]);
      expect(dispatcher.onPagesRelocated.mock.calls).toEqual([
        [{ pages: [{ page: x, pagePath: `${to}/x` }] }],
      ]);
      expect(dispatcher.onPageRenamed).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['/a', '/a/b'],
    ['/a/b', '/a'],
  ])('moves the pages of a resumed nested rename %s -> %s one by one', async (from, to) => {
    const { dispatcher, handle } = setUp();
    const x = page(`${from}/x`);
    const extras = resumed(from, to);

    await handle([x, page(`${from}/empty`, { isEmpty: true })], extras);
    await handle([page(`${from}/y`)], extras);

    expect(dispatcher.onPageRenamed.mock.calls).toEqual([
      [{ page: x, oldPath: `${from}/x`, newPath: `${to}/x` }],
      [
        expect.objectContaining({
          oldPath: `${from}/y`,
          newPath: `${to}/y`,
        }),
      ],
    ]);
    expect(dispatcher.onBulkOperation).not.toHaveBeenCalled();
    expect(dispatcher.onPagesRelocated).not.toHaveBeenCalled();
  });

  it('moves each namespace of an uninterrupted rename once, in the first batch holding it', async () => {
    const { dispatcher, handle, folderMoves } = setUp();
    const extras: PageUpdateManyEventExtras = {
      scope: 'subtree',
      oldPagePathPrefix: '/a',
      newPagePathPrefix: '/c',
      operation: {},
    };

    await handle([page('/a/x')], extras);
    await handle([page('/a/y'), page('/a/z', { onlyMe: true })], extras);

    expect(folderMoves()).toEqual([
      {
        type: 'rename-prefix',
        namespaces: ['public'],
        oldPrefix: '/a',
        newPrefix: '/c',
      },
      {
        type: 'rename-prefix',
        namespaces: ['only-me'],
        oldPrefix: '/a',
        newPrefix: '/c',
      },
    ]);
    expect(dispatcher.onPagesRelocated).not.toHaveBeenCalled();
    expect(dispatcher.onPageRenamed).not.toHaveBeenCalled();
  });

  describe('a folder move whose rename-prefix could not be written', () => {
    const subtree = (
      oldPagePathPrefix: string,
      newPagePathPrefix: string,
    ): PageUpdateManyEventExtras => ({
      scope: 'subtree',
      oldPagePathPrefix,
      newPagePathPrefix,
      operation: {},
    });

    it.each([
      ['a resumed', resumed],
      ['an uninterrupted', subtree],
    ])('moves only the namespaces that failed again in the next batch of %s rename that is not nested', async (_kind, extrasOf) => {
      const { dispatcher, handle, folderMoves } = setUp();
      const extras = extrasOf('/a', '/c');
      dispatcher.onBulkOperation.mockResolvedValueOnce(['only-me']);

      await handle([page('/a/x'), page('/a/y', { onlyMe: true })], extras);
      await handle([page('/a/z'), page('/a/w', { onlyMe: true })], extras);
      await handle([page('/a/v'), page('/a/u', { onlyMe: true })], extras);

      expect(folderMoves().map(({ namespaces }) => namespaces)).toEqual([
        ['only-me', 'public'],
        ['only-me'],
      ]);
    });

    it('moves every namespace of the batch again in the next batch when the folder move fails as a whole', async () => {
      const { dispatcher, handle, folderMoves } = setUp();
      const extras = resumed('/a', '/c');
      dispatcher.onBulkOperation.mockRejectedValueOnce(new Error('boom'));

      await handle([page('/a/x')], extras);
      await handle([page('/a/y')], extras);

      expect(folderMoves().map(({ namespaces }) => namespaces)).toEqual([
        ['public'],
        ['public'],
      ]);
    });

    it('does not move a namespace again for a nested rename', async () => {
      const { dispatcher, handle, folderMoves } = setUp();
      const extras = subtree('/a', '/a/b');
      dispatcher.onBulkOperation.mockResolvedValueOnce(['public']);

      await handle([page('/a/x')], extras);
      await handle([page('/a/y')], extras);

      expect(folderMoves().map(({ namespaces }) => namespaces)).toEqual([
        ['public'],
      ]);
    });
  });

  it('moves the listed pages of a v4 rename one by one', async () => {
    const { dispatcher, handle } = setUp();
    const x = page('/a/x');

    await handle([x, page('/a/empty', { isEmpty: true })], {
      scope: 'listed-pages',
      oldPagePathPrefix: '/a',
      newPagePathPrefix: '/c',
    });

    expect(dispatcher.onPageRenamed.mock.calls).toEqual([
      [{ page: x, oldPath: '/a/x', newPath: '/c/x' }],
    ]);
    expect(dispatcher.onBulkOperation).not.toHaveBeenCalled();
    expect(dispatcher.onPagesRelocated).not.toHaveBeenCalled();
  });
});
