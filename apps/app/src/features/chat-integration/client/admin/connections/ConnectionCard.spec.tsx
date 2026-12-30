// One connection's card: what is always visible (name, service, state,
// connection status, what the service can do), the settings collapse that is
// closed at first and fetches nothing until it is first opened, and what a
// disconnected connection says instead (when it disappears, how to reconnect).

import type { CapabilityReport, ConnectionStatusView } from '@growi/chat';
import { ErrorV3 } from '@growi/core/dist/models';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AdminRelationListItem } from '../types';

const mocks = vi.hoisted(() => ({
  fetchCapabilities: vi.fn(),
  fetchConnectionStatus: vi.fn(),
  fetchSettingsFor: vi.fn(),
  fetchChannelList: vi.fn(),
  unpairRelation: vi.fn(),
  apiv3Get: vi.fn(),
}));

const pending = (): Promise<never> => new Promise(() => {});

vi.mock('../api', () => ({
  fetchCapabilitiesFor: () => mocks.fetchCapabilities,
  fetchConnectionStatusFor: () => mocks.fetchConnectionStatus,
  fetchSettingsFor: mocks.fetchSettingsFor,
  fetchChannelList: mocks.fetchChannelList,
  saveSettingsFor: vi.fn(),
  deleteNotificationDestination: vi.fn(),
  unpairRelationFor: mocks.unpairRelation,
}));

// NotificationDestinationsSection reads its list through apiv3Get directly.
vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: mocks.apiv3Get,
  apiv3Post: vi.fn(),
  apiv3Delete: vi.fn(),
}));

vi.mock('~/client/util/toastr', () => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));

import { ConnectionCard } from './ConnectionCard';

const TOGGLE = 'chat_integration.card.settings_toggle';
const DISCONNECT = 'chat_integration.disconnect.confirm';
const PERMISSIONS_TITLE = 'chat_integration.permissions.title';
const DESTINATIONS_TITLE = 'chat_integration.notification_destinations.title';
const DESTINATIONS_ENDPOINT =
  '/chat-integration/admin/relations/rel1/notification-destinations';

const ACTIVE: AdminRelationListItem = {
  relationId: 'rel1',
  platform: 'slack',
  workspaceId: 'T001',
  workspaceName: 'Acme Workspace',
  label: 'Acme Wiki',
  state: 'active',
  createdAt: '2026-01-01T00:00:00.000Z',
  unpairedAt: null,
};

const UNPAIRED: AdminRelationListItem = {
  ...ACTIVE,
  state: 'unpaired',
  unpairedAt: '2026-02-01T00:00:00.000Z',
};

const REPORT: CapabilityReport = {
  platforms: [
    {
      platform: 'slack',
      capabilities: [
        { capability: 'slashCommand', level: 'full', substitute: null },
      ],
    },
  ],
};

const CONNECTED: ConnectionStatusView = {
  platform: 'slack',
  health: 'connected',
  since: '2026-01-01T00:00:00.000Z',
};

const renderCard = (relation: AdminRelationListItem) => {
  const onDisconnected = vi.fn();
  const view = render(
    <SWRConfig
      value={{
        provider: () => new Map(),
        dedupingInterval: 0,
        shouldRetryOnError: false,
      }}
    >
      <ConnectionCard relation={relation} onDisconnected={onDisconnected} />
    </SWRConfig>,
  );
  return { ...view, onDisconnected };
};

const toggleButton = () => screen.getByRole('button', { name: TOGGLE });

const destinationsFetched = (): boolean =>
  mocks.apiv3Get.mock.calls.some(([url]) => url === DESTINATIONS_ENDPOINT);

describe('ConnectionCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchCapabilities.mockResolvedValue(REPORT);
    mocks.fetchConnectionStatus.mockResolvedValue(CONNECTED);
    mocks.fetchSettingsFor.mockReturnValue(pending);
    mocks.fetchChannelList.mockReturnValue(pending);
    mocks.apiv3Get.mockImplementation(pending);
  });

  it('shows the name, service, state, connection status and what the service can do', async () => {
    renderCard(ACTIVE);

    expect(screen.getByText('Acme Wiki')).toBeTruthy();
    expect(screen.getByText('chat_integration.platform.slack')).toBeTruthy();
    expect(screen.getByText('chat_integration.status.active')).toBeTruthy();
    expect(screen.getByText('chat_integration.card.capabilities')).toBeTruthy();
    expect(
      (await screen.findByText('chat_integration.health.connected')).classList,
    ).toContain('text-success');
    expect(
      await screen.findByText('chat_integration.capability.slash_command'),
    ).toBeTruthy();
  });

  it('falls back to the workspace name when the connection has no label', async () => {
    renderCard({ ...ACTIVE, label: null });

    expect(screen.getByText('Acme Workspace')).toBeTruthy();
    await screen.findByText('chat_integration.health.connected');
  });

  it('keeps the settings closed and fetches no permissions or destinations until first opened', async () => {
    renderCard(ACTIVE);

    await screen.findByText('chat_integration.health.connected');
    expect(toggleButton().getAttribute('aria-expanded')).toBe('false');
    expect(toggleButton().textContent).toContain('expand_more');
    expect(screen.queryByText(PERMISSIONS_TITLE)).toBeNull();
    expect(screen.queryByText(DESTINATIONS_TITLE)).toBeNull();
    expect(screen.queryByRole('button', { name: DISCONNECT })).toBeNull();
    expect(mocks.fetchSettingsFor).not.toHaveBeenCalled();
    expect(mocks.fetchChannelList).not.toHaveBeenCalled();
    expect(destinationsFetched()).toBe(false);

    await userEvent.click(toggleButton());

    expect(toggleButton().getAttribute('aria-expanded')).toBe('true');
    expect(toggleButton().textContent).toContain('expand_less');
    expect(screen.getByText(PERMISSIONS_TITLE)).toBeTruthy();
    expect(screen.getByText(DESTINATIONS_TITLE)).toBeTruthy();
    await waitFor(() => {
      expect(mocks.fetchSettingsFor).toHaveBeenCalledWith('rel1');
      expect(mocks.fetchChannelList).toHaveBeenCalledWith('rel1');
      expect(destinationsFetched()).toBe(true);
    });
  });

  it('keeps the settings rendered after they are closed again', async () => {
    renderCard(ACTIVE);
    await screen.findByText('chat_integration.health.connected');

    await userEvent.click(toggleButton());
    await userEvent.click(toggleButton());

    expect(toggleButton().getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText(PERMISSIONS_TITLE)).toBeTruthy();
    expect(screen.getByText(DESTINATIONS_TITLE)).toBeTruthy();
  });

  it('opens the disconnect confirmation from the disconnect button in the settings', async () => {
    renderCard(ACTIVE);
    await screen.findByText('chat_integration.health.connected');

    await userEvent.click(toggleButton());
    await userEvent.click(screen.getByRole('button', { name: DISCONNECT }));

    expect(
      await screen.findByText(
        `chat_integration.disconnect.title ${JSON.stringify({ name: 'Acme Wiki' })}`,
      ),
    ).toBeTruthy();
  });

  it('tells the list to reload once the disconnect is confirmed and succeeds', async () => {
    mocks.unpairRelation.mockResolvedValue(undefined);
    const { onDisconnected } = renderCard(ACTIVE);
    await screen.findByText('chat_integration.health.connected');

    await userEvent.click(toggleButton());
    await userEvent.click(screen.getByRole('button', { name: DISCONNECT }));
    expect(mocks.unpairRelation).not.toHaveBeenCalled();
    expect(onDisconnected).not.toHaveBeenCalled();

    const dialog = await screen.findByRole('dialog');
    await userEvent.click(
      within(dialog).getByRole('button', { name: DISCONNECT }),
    );

    await waitFor(() => {
      expect(mocks.unpairRelation).toHaveBeenCalledWith('rel1');
      expect(onDisconnected).toHaveBeenCalledTimes(1);
    });
  });

  describe('when the proxy no longer accepts this GROWI', () => {
    beforeEach(() => {
      mocks.fetchConnectionStatus.mockRejectedValue([
        new ErrorV3('rejected', 'rejected'),
      ]);
    });

    it('explains where the disconnect is, and the disconnect is reachable in the settings', async () => {
      renderCard(ACTIVE);

      expect(
        await screen.findByText('chat_integration.connection_lost.detail'),
      ).toBeTruthy();
      expect(
        screen.getByText('chat_integration.status.connection_lost'),
      ).toBeTruthy();
      expect(
        screen.queryByText('chat_integration.health.connected'),
      ).toBeNull();

      await userEvent.click(toggleButton());

      expect(screen.getByRole('button', { name: DISCONNECT })).toBeTruthy();
    });
  });

  it('drops the last good health once a later check is rejected', async () => {
    mocks.fetchConnectionStatus
      .mockResolvedValueOnce(CONNECTED)
      .mockRejectedValue([new ErrorV3('rejected', 'rejected')]);
    render(
      <SWRConfig
        value={{
          provider: () => new Map(),
          dedupingInterval: 0,
          focusThrottleInterval: 0,
          shouldRetryOnError: false,
        }}
      >
        <ConnectionCard relation={ACTIVE} onDisconnected={vi.fn()} />
      </SWRConfig>,
    );
    expect(
      await screen.findByTestId('grw-chat-integration-connection-health'),
    ).toHaveTextContent('chat_integration.health.connected');

    fireEvent.focus(window);

    expect(
      await screen.findByText('chat_integration.connection_lost.detail'),
    ).toBeTruthy();
    expect(
      screen.queryByTestId('grw-chat-integration-connection-health'),
    ).toBeNull();
  });

  it('drops the last good health once a later check fails for another reason', async () => {
    mocks.fetchConnectionStatus
      .mockResolvedValueOnce(CONNECTED)
      .mockRejectedValue([new ErrorV3('unreachable', 'unreachable')]);
    render(
      <SWRConfig
        value={{
          provider: () => new Map(),
          dedupingInterval: 0,
          focusThrottleInterval: 0,
          shouldRetryOnError: false,
        }}
      >
        <ConnectionCard relation={ACTIVE} onDisconnected={vi.fn()} />
      </SWRConfig>,
    );
    expect(
      await screen.findByTestId('grw-chat-integration-connection-health'),
    ).toHaveTextContent('chat_integration.health.connected');

    fireEvent.focus(window);

    expect(
      await screen.findByText(
        'chat_integration.card.connection_status_load_failed',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByTestId('grw-chat-integration-connection-health'),
    ).toBeNull();
  });

  it('keeps the active state and says the status could not be read when the check fails for another reason', async () => {
    mocks.fetchConnectionStatus.mockRejectedValue([
      new ErrorV3('unreachable', 'unreachable'),
    ]);
    renderCard(ACTIVE);

    expect(
      await screen.findByText(
        'chat_integration.card.connection_status_load_failed',
      ),
    ).toBeTruthy();
    expect(screen.getByText('chat_integration.status.active')).toBeTruthy();
    expect(
      screen.queryByText('chat_integration.status.connection_lost'),
    ).toBeNull();
    expect(
      screen.queryByText('chat_integration.connection_lost.detail'),
    ).toBeNull();
  });

  describe('a disconnected connection', () => {
    it('has no settings collapse, and shows when it disappears and how to reconnect', () => {
      renderCard(UNPAIRED);

      expect(screen.queryByRole('button', { name: TOGGLE })).toBeNull();
      expect(screen.queryByText(PERMISSIONS_TITLE)).toBeNull();
      expect(screen.getByText('chat_integration.status.unpaired')).toBeTruthy();
      expect(
        screen.getByText(
          `chat_integration.card.removal_date ${JSON.stringify({ date: '2026-03-18', days: 45 })}`,
        ),
      ).toBeTruthy();
      expect(
        screen.getByText('chat_integration.card.reconnect_steps'),
      ).toBeTruthy();
    });

    it('fetches neither what the service can do nor its connection status', () => {
      renderCard(UNPAIRED);

      expect(mocks.fetchCapabilities).not.toHaveBeenCalled();
      expect(mocks.fetchConnectionStatus).not.toHaveBeenCalled();
      expect(
        screen.queryByText('chat_integration.card.capabilities'),
      ).toBeNull();
    });
  });
});
