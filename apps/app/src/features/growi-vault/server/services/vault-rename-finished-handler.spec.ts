import { PageGrant } from '@growi/core';
import { mock } from 'vitest-mock-extended';

import type { PageChangedEvent, VaultDispatcher } from './vault-dispatcher';
import {
  type ChangedPage,
  createVaultRenameFinishedHandler,
} from './vault-rename-finished-handler';

const page = (id: string, revision?: string): ChangedPage => ({
  _id: { toString: () => id },
  path: `/to/${id}`,
  grant: PageGrant.GRANT_PUBLIC,
  grantedGroups: [],
  grantedUsers: [],
  revision,
});

describe('createVaultRenameFinishedHandler', () => {
  it('writes the remaining pages when writing one of them fails', async () => {
    const dispatched: PageChangedEvent[] = [];
    const dispatcher = mock<VaultDispatcher>({
      onPageChanged: vi.fn((event: PageChangedEvent) => {
        if (event.page._id.toString() === 'failing') {
          return Promise.reject(new Error('write failed'));
        }
        dispatched.push(event);
        return Promise.resolve();
      }),
    });
    const handle = createVaultRenameFinishedHandler(dispatcher, async () => [
      page('failing', 'rev-f'),
      page('ok', 'rev-ok'),
    ]);

    await handle({
      fromPath: '/from',
      toPath: '/to',
      changedPageIds: ['failing', 'ok'],
    });

    expect(
      dispatched.map(({ type, page: { path }, revisionId }) => ({
        type,
        path,
        revisionId,
      })),
    ).toEqual([{ type: 'update', path: '/to/ok', revisionId: 'rev-ok' }]);
  });

  it('writes nothing for a page without a revision', async () => {
    const dispatcher = mock<VaultDispatcher>();
    const handle = createVaultRenameFinishedHandler(dispatcher, async () => [
      page('no-revision'),
    ]);

    await handle({
      fromPath: '/from',
      toPath: '/to',
      changedPageIds: ['no-revision'],
    });

    expect(dispatcher.onPageChanged).not.toHaveBeenCalled();
  });
});
