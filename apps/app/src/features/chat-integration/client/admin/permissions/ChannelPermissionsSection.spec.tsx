import {
  COMMAND_NAMES,
  COMMAND_TRAITS,
  type CommandName,
  toNativeChannelId,
} from '@growi/chat';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';

import { fetchChannelList, fetchSettingsFor, saveSettingsFor } from '../api';
import type { AdminChannelListView, RelationSettingsView } from '../types';
import { ChannelPermissionsSection } from './ChannelPermissionsSection';

vi.mock('../api', () => ({
  fetchSettingsFor: vi.fn(),
  fetchChannelList: vi.fn(),
  saveSettingsFor: vi.fn(),
}));

vi.mock('~/client/util/toastr', () => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count == null ? key : `${key}:${options.count}`,
  }),
}));

const SAVE = 'chat_integration.permissions.save';
const UNSAVED = 'chat_integration.permissions.unsaved_changes';
const UNAVAILABLE_TITLE = 'chat_integration.permissions.list_unavailable.title';
const UNAVAILABLE_HINT = 'chat_integration.permissions.list_unavailable_hint';

const ALL_COMMANDS: readonly CommandName[] = Object.values(COMMAND_NAMES);
const PLAIN = ALL_COMMANDS.find(
  (name) => COMMAND_TRAITS[name].directMessagePolicy !== 'separate-flag',
);
if (PLAIN == null) {
  throw new Error('need a command without a separate DM flag');
}

const settingsView = (
  version: number,
  channelPermissions: RelationSettingsView['settings']['channelPermissions'],
): RelationSettingsView => ({
  settings: { relationId: 'rel1', channelPermissions },
  version,
});

const AVAILABLE: AdminChannelListView = {
  channels: [
    {
      platform: 'slack',
      channelId: toNativeChannelId('C001'),
      channelName: 'general',
      isPrivate: false,
    },
  ],
  unavailable: null,
};

const stubApi = ({
  settings,
  channels,
}: {
  settings: () => Promise<RelationSettingsView>;
  channels: () => Promise<AdminChannelListView>;
}) => {
  const settingsFetcher = vi.fn(settings);
  const channelsFetcher = vi.fn(channels);
  vi.mocked(fetchSettingsFor).mockReturnValue(settingsFetcher);
  vi.mocked(fetchChannelList).mockReturnValue(channelsFetcher);
  return { settingsFetcher, channelsFetcher };
};

// Fresh SWR cache per render, as in this feature's other client specs.
const renderSection = () =>
  render(
    <SWRConfig
      value={{
        provider: () => new Map(),
        dedupingInterval: 0,
        focusThrottleInterval: 0,
      }}
    >
      <ChannelPermissionsSection relationId="rel1" />
    </SWRConfig>,
  );

describe('ChannelPermissionsSection', () => {
  beforeEach(() => {
    vi.mocked(saveSettingsFor).mockReset();
  });

  it('shows the form built from the saved settings, without the settings version', async () => {
    stubApi({
      settings: async () =>
        settingsView(42, [{ commandName: PLAIN, allowedChannels: 'all' }]),
      channels: async () => AVAILABLE,
    });

    renderSection();

    expect(await screen.findByRole('combobox', { name: PLAIN })).toHaveValue(
      'all',
    );
    expect(screen.queryByText(/42/)).not.toBeInTheDocument();
    expect(screen.queryByText(/version/i)).not.toBeInTheDocument();
  });

  it('shows at the top that the list is unavailable, with a readable reason instead of the raw one', async () => {
    stubApi({
      settings: async () => settingsView(1, []),
      channels: async () => ({ channels: [], unavailable: 'unreachable' }),
    });

    renderSection();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(UNAVAILABLE_TITLE);
    expect(alert).toHaveTextContent(
      'chat_integration.permissions.list_unavailable.reason.unreachable',
    );
    expect(screen.queryByText('unreachable')).not.toBeInTheDocument();
  });

  it('treats a failed channel-list request as unavailable', async () => {
    stubApi({
      settings: async () =>
        settingsView(1, [
          { commandName: PLAIN, allowedChannels: [toNativeChannelId('C001')] },
        ]),
      channels: () => Promise.reject(new Error('network down')),
    });

    renderSection();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      UNAVAILABLE_TITLE,
    );
    expect(screen.getByText(UNAVAILABLE_HINT)).toBeInTheDocument();
  });

  it('refetches the settings on focus but never the channel list', async () => {
    const { settingsFetcher, channelsFetcher } = stubApi({
      settings: async () => settingsView(1, []),
      channels: async () => AVAILABLE,
    });

    renderSection();
    await screen.findByRole('combobox', { name: PLAIN });
    const settingsCallsBefore = settingsFetcher.mock.calls.length;

    act(() => {
      fireEvent.focus(window);
    });

    await waitFor(() =>
      expect(settingsFetcher.mock.calls.length).toBeGreaterThan(
        settingsCallsBefore,
      ),
    );
    expect(channelsFetcher).toHaveBeenCalledTimes(1);
  });

  it('rebuilds the form from the saved content after a successful save', async () => {
    let saved = settingsView(1, []);
    stubApi({
      settings: async () => saved,
      channels: async () => AVAILABLE,
    });
    vi.mocked(saveSettingsFor).mockImplementation(
      (_relationId, channelPermissions) => {
        saved = settingsView(2, channelPermissions);
        return Promise.resolve({
          status: 'saved',
          version: 2,
          push: { ok: true },
        });
      },
    );
    const user = userEvent.setup();

    renderSection();
    await user.selectOptions(
      await screen.findByRole('combobox', { name: PLAIN }),
      'none',
    );
    expect(screen.getByText(UNSAVED)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: SAVE }));

    await waitFor(() =>
      expect(screen.queryByText(UNSAVED)).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('combobox', { name: PLAIN })).toHaveValue('none');
    expect(screen.getByRole('button', { name: SAVE })).toBeDisabled();
  });
});
