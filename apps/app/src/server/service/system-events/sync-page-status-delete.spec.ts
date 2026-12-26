import EventEmitter from 'node:events';
import type { IPagePopulatedToShowRevision, IUserHasId } from '@growi/core';
import { mock } from 'vitest-mock-extended';

import type Crowi from '~/server/crowi';

import type { S2sMessagingService } from '../s2s-messaging/base';
import SyncPageStatusService from './sync-page-status';

describe("SyncPageStatusService on the page 'delete' event", () => {
  it('notifies with the user who deleted the page, not the deleted page', () => {
    const emitter = new EventEmitter();
    const roomEmit = vi.fn();
    const except = vi.fn(() => ({ emit: roomEmit }));
    const socketIoService = {
      getDefaultSocket: () => ({ in: () => ({ except }) }),
    };
    const s2sMessagingService = mock<S2sMessagingService>();
    new SyncPageStatusService(
      mock<Crowi>({
        events: { page: emitter as unknown as Crowi['events']['page'] },
      }),
      s2sMessagingService,
      socketIoService,
    );

    const fields = {
      _id: 'page1',
      revision: { _id: 'rev1', body: 'body', origin: 'editor' },
    };
    // like a model instance, which the serializer copies before depopulating
    const page = {
      ...fields,
      toObject: () => ({ ...fields }),
    } as unknown as IPagePopulatedToShowRevision;
    const deletedPage = {
      _id: 'page1',
      path: '/trash/page',
      grant: 1,
      creator: 'user0',
    };
    const user = {
      _id: 'user1',
      name: 'Alice',
      username: 'alice',
      password: 'secret',
    } as unknown as IUserHasId;

    emitter.emit('delete', page, deletedPage, user);

    const [, message] = roomEmit.mock.calls[0];
    const { remoteLastUpdateUser, lastUpdateUsername } =
      message.s2cMessagePageUpdated;
    expect(remoteLastUpdateUser).toEqual({
      _id: 'user1',
      name: 'Alice',
      username: 'alice',
    });
    expect(lastUpdateUsername).toBe('Alice');
    expect(except).toHaveBeenCalledWith('user:user1');
    expect(s2sMessagingService.publish).toHaveBeenCalledWith(
      expect.objectContaining({ s2cMessageBody: message }),
    );
  });
});
