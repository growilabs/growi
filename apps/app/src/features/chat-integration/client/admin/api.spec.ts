import {
  COMMAND_NAMES,
  type RelationSettings,
  toNativeChannelId,
} from '@growi/chat';

import { apiv3Delete, apiv3Get, apiv3Post } from '~/client/util/apiv3-client';

import {
  deleteNotificationDestination,
  fetchChannelList,
  saveSettingsFor,
  unpairRelationFor,
} from './api';
import type { AdminChannelListView, SaveSettingsOutcome } from './types';

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: vi.fn(),
  apiv3Delete: vi.fn(),
  apiv3Post: vi.fn(),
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

describe('saveSettingsFor', () => {
  it('posts the channel permissions to the relation-scoped settings route and returns the outcome', async () => {
    const outcome: SaveSettingsOutcome = {
      status: 'saved',
      version: 4,
      push: { ok: true },
    };
    vi.mocked(apiv3Post).mockResolvedValueOnce({ data: outcome } as never);
    const channelPermissions: RelationSettings['channelPermissions'] = [
      { commandName: COMMAND_NAMES.search, allowedChannels: 'all' },
    ];

    await expect(saveSettingsFor('rel1', channelPermissions)).resolves.toEqual(
      outcome,
    );
    expect(apiv3Post).toHaveBeenCalledWith(
      '/chat-integration/admin/relations/rel1/settings',
      { channelPermissions },
    );
  });
});

describe('unpairRelationFor', () => {
  it('posts an empty body to the relation-scoped unpair route', async () => {
    vi.mocked(apiv3Post).mockResolvedValueOnce({
      data: { status: 'unpaired' },
    } as never);

    await expect(unpairRelationFor('rel1')).resolves.toBeUndefined();
    expect(apiv3Post).toHaveBeenCalledWith(
      '/chat-integration/admin/relations/rel1/unpair',
      {},
    );
  });
});
