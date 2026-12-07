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
  {
    revision,
    isEmpty,
    onlyMe = false,
  }: { revision?: string; isEmpty?: boolean; onlyMe?: boolean } = {},
): RenamedDescendant => ({
  _id: { toString: () => `id:${path}` },
  path,
  grant: onlyMe ? PageGrant.GRANT_OWNER : PageGrant.GRANT_PUBLIC,
  grantedGroups: [],
  grantedUsers: [],
  revision,
  isEmpty,
});

const setUp = () => {
  const dispatcher = mock<VaultDispatcher>({
    onPageRenamed: vi.fn().mockResolvedValue(undefined),
    onBulkOperation: vi.fn().mockResolvedValue(undefined),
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
      const x = page('/a/x', { revision: 'r1' });
      const y = page('/a/y', { revision: 'r2', onlyMe: true });
      const z = page('/a/z', { revision: 'r3' });
      const w = page('/a/y/w', { revision: 'r4', onlyMe: true });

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
              { page: x, pagePath: '/c/x', revisionId: 'r1' },
              { page: y, pagePath: '/c/y', revisionId: 'r2' },
            ],
          },
        ],
        [
          {
            pages: [
              { page: z, pagePath: '/c/z', revisionId: 'r3' },
              { page: w, pagePath: '/c/y/w', revisionId: 'r4' },
            ],
          },
        ],
      ]);
      expect(dispatcher.onPageRenamed).not.toHaveBeenCalled();
    });

    it('moves the namespaces again for another resume', async () => {
      const { handle, folderMoves } = setUp();

      await handle([page('/a/x', { revision: 'r1' })], resumed('/a', '/c'));
      await handle([page('/a/y', { revision: 'r2' })], resumed('/a', '/c'));

      expect(folderMoves()).toHaveLength(2);
    });

    it('rewrites neither empty pages nor pages without a revision', async () => {
      const { dispatcher, handle } = setUp();
      const x = page('/a/x', { revision: 'r1' });

      await handle(
        [
          x,
          page('/a/empty', { isEmpty: true }),
          page('/a/no-revision'),
          page('/a/empty-revision', { revision: '' }),
        ],
        resumed('/a', '/c'),
      );

      expect(dispatcher.onPagesRelocated.mock.calls).toEqual([
        [{ pages: [{ page: x, pagePath: '/c/x', revisionId: 'r1' }] }],
      ]);
    });

    it('rewrites the batch even when moving its folders fails', async () => {
      const { dispatcher, handle } = setUp();
      dispatcher.onBulkOperation.mockRejectedValueOnce(new Error('boom'));
      const x = page('/a/x', { revision: 'r1' });

      await expect(handle([x], resumed('/a', '/c'))).resolves.toBeUndefined();

      expect(dispatcher.onPagesRelocated.mock.calls).toEqual([
        [{ pages: [{ page: x, pagePath: '/c/x', revisionId: 'r1' }] }],
      ]);
    });

    it.each([
      ['/a', '/ab'],
      ['/ab', '/a'],
    ])('treats %s -> %s, which only share a name prefix, as not nested', async (from, to) => {
      const { dispatcher, handle, folderMoves } = setUp();
      const x = page(`${from}/x`, { revision: 'r1' });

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
        [{ pages: [{ page: x, pagePath: `${to}/x`, revisionId: 'r1' }] }],
      ]);
      expect(dispatcher.onPageRenamed).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['/a', '/a/b'],
    ['/a/b', '/a'],
  ])('moves the pages of a resumed nested rename %s -> %s one by one', async (from, to) => {
    const { dispatcher, handle } = setUp();
    const x = page(`${from}/x`, { revision: 'r1' });
    const extras = resumed(from, to);

    await handle([x, page(`${from}/empty`, { isEmpty: true })], extras);
    await handle([page(`${from}/y`, { revision: 'r2' })], extras);

    expect(dispatcher.onPageRenamed.mock.calls).toEqual([
      [{ page: x, oldPath: `${from}/x`, newPath: `${to}/x`, revisionId: 'r1' }],
      [
        expect.objectContaining({
          oldPath: `${from}/y`,
          newPath: `${to}/y`,
          revisionId: 'r2',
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

    await handle([page('/a/x', { revision: 'r1' })], extras);
    await handle(
      [
        page('/a/y', { revision: 'r2' }),
        page('/a/z', { revision: 'r3', onlyMe: true }),
      ],
      extras,
    );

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

  it('moves the listed pages of a v4 rename one by one', async () => {
    const { dispatcher, handle } = setUp();
    const x = page('/a/x', { revision: 'r1' });

    await handle([x, page('/a/empty', { isEmpty: true })], {
      scope: 'listed-pages',
      oldPagePathPrefix: '/a',
      newPagePathPrefix: '/c',
    });

    expect(dispatcher.onPageRenamed.mock.calls).toEqual([
      [{ page: x, oldPath: '/a/x', newPath: '/c/x', revisionId: 'r1' }],
    ]);
    expect(dispatcher.onBulkOperation).not.toHaveBeenCalled();
    expect(dispatcher.onPagesRelocated).not.toHaveBeenCalled();
  });
});
