import { toNativeChannelId } from '@growi/chat';

import { apiv3Delete, apiv3Get } from '~/client/util/apiv3-client';

import { deleteNotificationDestination, fetchChannelList } from './api';
import type { AdminChannelListView } from './types';

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: vi.fn(),
  apiv3Delete: vi.fn(),
}));

describe('fetchChannelList', () => {
  it('reads the relation-scoped channels route and returns the view body', async () => {
    const view: AdminChannelListView = {
      channels: [
        {
          platform: 'slack',
          channelId: toNativeChannelId('C1'),
          channelName: 'general',
          isPrivate: false,
        },
      ],
      unavailable: null,
    };
    vi.mocked(apiv3Get).mockResolvedValueOnce({ data: view } as never);

    await expect(fetchChannelList('rel1')()).resolves.toEqual(view);
    expect(apiv3Get).toHaveBeenCalledWith(
      '/chat-integration/admin/relations/rel1/channels',
    );
  });

  it('passes an unavailable view through as a value', async () => {
    const view: AdminChannelListView = {
      channels: [],
      unavailable: 'proxy-unreachable',
    };
    vi.mocked(apiv3Get).mockResolvedValueOnce({ data: view } as never);

    await expect(fetchChannelList('rel1')()).resolves.toEqual(view);
  });
});

describe('deleteNotificationDestination', () => {
  it('sends the identifier as query params on DELETE to the destinations route', async () => {
    vi.mocked(apiv3Delete).mockResolvedValueOnce({
      data: { status: 'deleted' },
    } as never);

    await deleteNotificationDestination('rel1', {
      channelId: 'C1',
      pathPattern: '/team/*',
    });

    expect(apiv3Delete).toHaveBeenCalledWith(
      '/chat-integration/admin/relations/rel1/notification-destinations',
      { channelId: 'C1', pathPattern: '/team/*' },
    );
  });
});
