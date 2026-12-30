// Contract of the notification destinations section: what the administrator
// can add (and why the Add button may be blocked), per-row delete without a
// confirmation step, and result sentences that are keys, never server text.

import { ErrorV3 } from '@growi/core/dist/models';
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiv3Get: vi.fn(),
  apiv3Post: vi.fn(),
  deleteNotificationDestination: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: mocks.apiv3Get,
  apiv3Post: mocks.apiv3Post,
}));

vi.mock('./api', () => ({
  deleteNotificationDestination: mocks.deleteNotificationDestination,
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));

vi.mock('~/client/util/toastr', () => ({
  toastError: mocks.toastError,
  toastSuccess: mocks.toastSuccess,
}));

import { NotificationDestinationsSection } from './NotificationDestinationsSection';

const KEY = 'chat_integration.notification_destinations';
const RELATION_ID = 'relation-1';
const ENDPOINT = `/chat-integration/admin/relations/${RELATION_ID}/notification-destinations`;

const GENERAL_ROW = {
  platform: 'slack',
  channelId: 'C0001',
  channelName: 'general',
  pathPattern: '/*',
  triggerEvents: ['pageCreate'],
};
const DOCS_ROW = {
  platform: 'slack',
  channelId: 'C0002',
  channelName: 'random',
  pathPattern: '/docs/*',
  triggerEvents: ['pageEdit', 'comment'],
};

const CHANNELS = [
  {
    platform: 'slack',
    channelId: 'C0001',
    channelName: 'general',
    isPrivate: false,
  },
  {
    platform: 'slack',
    channelId: 'C0002',
    channelName: 'random',
    isPrivate: true,
  },
];

const viewOf = (
  overrides: Partial<{
    destinations: unknown[];
    channelsUnavailable: string | null;
    overlaps: unknown[];
    overlapsMayBeStale: boolean;
  }> = {},
) => ({
  data: {
    destinations: [GENERAL_ROW, DOCS_ROW],
    channels: CHANNELS,
    channelsUnavailable: null,
    overlaps: [],
    overlapsMayBeStale: false,
    ...overrides,
  },
});

const renderSection = () =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <NotificationDestinationsSection relationId={RELATION_ID} />
    </SWRConfig>,
  );

const addButton = () => screen.getByRole('button', { name: `${KEY}.add` });

const rowOf = (channelId: string) => {
  const row = screen
    .getAllByTestId('grw-chat-integration-destination-row')
    .find((each) => within(each).queryByText(channelId) != null);
  if (row == null) throw new Error(`no row for ${channelId}`);
  return row;
};

describe('NotificationDestinationsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.apiv3Get.mockResolvedValue(viewOf());
  });

  afterEach(() => {
    cleanup();
  });

  describe('adding a destination', () => {
    it('keeps the add form folded behind a toggle until it is opened, and folds it again after an add', async () => {
      mocks.apiv3Post.mockResolvedValue({});
      const user = userEvent.setup();
      renderSection();
      const toggle = await screen.findByRole('button', {
        name: `${KEY}.add_toggle`,
      });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');

      await user.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');

      await user.selectOptions(
        screen.getByLabelText(`${KEY}.form.channel`, { selector: 'select' }),
        'C0001',
      );
      await user.click(
        screen.getByLabelText('notification_settings.event_pageCreate'),
      );
      await user.click(addButton());

      await waitFor(() => {
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
      });
    });

    it('keeps Add disabled while no channel is selected, even with events chosen', async () => {
      const user = userEvent.setup();
      renderSection();
      await screen.findByTestId('grw-chat-integration-destination-form');

      await user.click(
        screen.getByLabelText('notification_settings.event_pageEdit'),
      );

      expect(addButton()).toBeDisabled();
    });

    it('keeps Add disabled and shows the reason while no delivery event is chosen', async () => {
      const user = userEvent.setup();
      renderSection();
      await screen.findByTestId('grw-chat-integration-destination-form');

      await user.selectOptions(
        screen.getByLabelText(`${KEY}.form.channel`, { selector: 'select' }),
        'C0002',
      );

      expect(addButton()).toBeDisabled();
      expect(screen.getByText(`${KEY}.form.no_events`)).toBeInTheDocument();
    });

    it('enables Add, hides the reason, and posts the channel IDENTIFIER once a channel and an event are chosen', async () => {
      mocks.apiv3Post.mockResolvedValue({
        data: { status: 'saved', destination: {} },
      });
      const user = userEvent.setup();
      renderSection();
      await screen.findByTestId('grw-chat-integration-destination-form');

      await user.selectOptions(
        screen.getByLabelText(`${KEY}.form.channel`, { selector: 'select' }),
        screen.getByRole('option', { name: /random/ }),
      );
      await user.clear(screen.getByLabelText(`${KEY}.form.path`));
      await user.type(screen.getByLabelText(`${KEY}.form.path`), '/team/*');
      await user.click(
        screen.getByLabelText('notification_settings.event_pageEdit'),
      );

      expect(screen.queryByText(`${KEY}.form.no_events`)).toBeNull();
      expect(addButton()).toBeEnabled();

      await user.click(addButton());

      await waitFor(() => {
        expect(mocks.apiv3Post).toHaveBeenCalledWith(ENDPOINT, {
          channelId: 'C0002',
          pathPattern: '/team/*',
          triggerEvents: ['pageEdit'],
        });
      });
      expect(mocks.toastSuccess).toHaveBeenCalledWith(`${KEY}.saved`);
    });

    it('reports a failed add with a sentence key, not the server text', async () => {
      mocks.apiv3Post.mockRejectedValue([
        new ErrorV3('raw server english', 'some-code'),
      ]);
      const user = userEvent.setup();
      renderSection();
      await screen.findByTestId('grw-chat-integration-destination-form');

      await user.selectOptions(
        screen.getByLabelText(`${KEY}.form.channel`, { selector: 'select' }),
        'C0001',
      );
      await user.click(
        screen.getByLabelText('notification_settings.event_pageCreate'),
      );
      await user.click(addButton());

      await waitFor(() => {
        expect(mocks.toastError).toHaveBeenCalledWith(`${KEY}.save_failed`);
      });
    });

    it('labels delivery events with the existing notification settings keys', async () => {
      renderSection();
      await screen.findByTestId('grw-chat-integration-destination-form');

      for (const event of [
        'pageCreate',
        'pageEdit',
        'pageMove',
        'pageDelete',
        'pageLike',
        'comment',
      ]) {
        expect(
          screen.getByLabelText(`notification_settings.event_${event}`),
        ).toBeInTheDocument();
      }
    });

    it('describes a private channel option with the shared channel marker', async () => {
      renderSection();
      await screen.findByTestId('grw-chat-integration-destination-form');

      expect(
        screen.getByRole('option', {
          name: '#random (C0002) chat_integration.channel.private_mark',
        }),
      ).toBeInTheDocument();
    });
  });

  describe('deleting a destination', () => {
    it('deletes the row that was pressed, with no confirmation step, then reloads the list and notifies', async () => {
      mocks.deleteNotificationDestination.mockResolvedValue(undefined);
      const user = userEvent.setup();
      renderSection();
      await screen.findAllByTestId('grw-chat-integration-destination-row');
      mocks.apiv3Get.mockResolvedValue(viewOf({ destinations: [GENERAL_ROW] }));

      await user.click(
        within(rowOf('C0002')).getByRole('button', { name: `${KEY}.delete` }),
      );

      expect(mocks.deleteNotificationDestination).toHaveBeenCalledWith(
        RELATION_ID,
        { channelId: 'C0002', pathPattern: '/docs/*' },
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      await waitFor(() => {
        expect(
          screen.getAllByTestId('grw-chat-integration-destination-row'),
        ).toHaveLength(1);
      });
      expect(mocks.toastSuccess).toHaveBeenCalledWith(`${KEY}.deleted`);
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('treats a not-found answer as already gone: reloads the list and shows no failure', async () => {
      mocks.deleteNotificationDestination.mockRejectedValue([
        new ErrorV3(
          'No such notification destination',
          'destination-not-found',
        ),
      ]);
      const user = userEvent.setup();
      renderSection();
      await screen.findAllByTestId('grw-chat-integration-destination-row');
      mocks.apiv3Get.mockResolvedValue(viewOf({ destinations: [GENERAL_ROW] }));

      await user.click(
        within(rowOf('C0002')).getByRole('button', { name: `${KEY}.delete` }),
      );

      await waitFor(() => {
        expect(
          screen.getAllByTestId('grw-chat-integration-destination-row'),
        ).toHaveLength(1);
      });
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('shows a failure sentence for any other failure and keeps the row', async () => {
      mocks.deleteNotificationDestination.mockRejectedValue([
        new ErrorV3('boom', 'internal-error'),
      ]);
      const user = userEvent.setup();
      renderSection();
      await screen.findAllByTestId('grw-chat-integration-destination-row');

      await user.click(
        within(rowOf('C0002')).getByRole('button', { name: `${KEY}.delete` }),
      );

      await waitFor(() => {
        expect(mocks.toastError).toHaveBeenCalledWith(`${KEY}.delete_failed`);
      });
      expect(
        screen.getAllByTestId('grw-chat-integration-destination-row'),
      ).toHaveLength(2);
      expect(mocks.toastSuccess).not.toHaveBeenCalled();
    });
  });

  describe('overlap and availability notices', () => {
    it('names the overlapping channels in the double-posting warning', async () => {
      mocks.apiv3Get.mockResolvedValue(
        viewOf({
          overlaps: [
            { channelId: 'C0001', channelName: 'general' },
            { channelId: 'C0002', channelName: 'random' },
          ],
        }),
      );
      renderSection();

      const warning = await screen.findByTestId(
        'grw-chat-integration-destination-overlap-warning',
      );
      expect(warning).toHaveTextContent(`${KEY}.overlap_warning`);
      expect(warning).toHaveTextContent('general');
      expect(warning).toHaveTextContent('random');
    });

    it('shows no overlap warning or stale notice when nothing overlaps', async () => {
      renderSection();
      await screen.findByTestId('grw-chat-integration-destination-form');

      expect(
        screen.queryByTestId(
          'grw-chat-integration-destination-overlap-warning',
        ),
      ).toBeNull();
      expect(
        screen.queryByTestId('grw-chat-integration-destination-overlap-stale'),
      ).toBeNull();
    });

    it('says the overlap check may be stale when the channel names could not be refreshed', async () => {
      mocks.apiv3Get.mockResolvedValue(
        viewOf({
          channelsUnavailable: 'unreachable',
          overlapsMayBeStale: true,
        }),
      );
      renderSection();

      expect(
        await screen.findByTestId(
          'grw-chat-integration-destination-overlap-stale',
        ),
      ).toHaveTextContent(`${KEY}.overlap_stale`);
    });

    it('offers no add form when the channel list is unavailable, but still lists and allows deleting rows', async () => {
      mocks.apiv3Get.mockResolvedValue(
        viewOf({ channelsUnavailable: 'unreachable' }),
      );
      renderSection();

      await screen.findAllByTestId('grw-chat-integration-destination-row');
      expect(
        screen.queryByTestId('grw-chat-integration-destination-form'),
      ).toBeNull();
      expect(
        within(rowOf('C0001')).getByRole('button', { name: `${KEY}.delete` }),
      ).toBeEnabled();
    });

    it('says nothing has been added when the list is empty', async () => {
      mocks.apiv3Get.mockResolvedValue(viewOf({ destinations: [] }));
      renderSection();

      expect(await screen.findByText(`${KEY}.none_yet`)).toBeInTheDocument();
    });
  });
});
