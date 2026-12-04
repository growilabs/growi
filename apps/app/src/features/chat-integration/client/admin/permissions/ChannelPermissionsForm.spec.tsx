import {
  COMMAND_NAMES,
  COMMAND_TRAITS,
  type CommandName,
  type RelationSettings,
  toNativeChannelId,
} from '@growi/chat';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { saveSettingsFor } from '../api';
import type { AdminChannelListView, SaveSettingsOutcome } from '../types';
import { ChannelPermissionsForm } from './ChannelPermissionsForm';

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../api', () => ({ saveSettingsFor: vi.fn() }));

vi.mock('~/client/util/toastr', () => ({
  toastSuccess: mocks.toastSuccess,
  toastWarning: mocks.toastWarning,
  toastError: mocks.toastError,
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count == null ? key : `${key}:${options.count}`,
  }),
}));

const SAVE = 'chat_integration.permissions.save';
const UNSAVED = 'chat_integration.permissions.unsaved_changes';
const NO_CHANNEL_SELECTED =
  'chat_integration.permissions.error.no_channel_selected';
const CANNOT_CHOOSE = 'chat_integration.permissions.error.list_unavailable';

const ALL_COMMANDS: readonly CommandName[] = Object.values(COMMAND_NAMES);
const commandsWhere = (
  predicate: (traits: (typeof COMMAND_TRAITS)[CommandName]) => boolean,
): readonly CommandName[] =>
  ALL_COMMANDS.filter((name) => predicate(COMMAND_TRAITS[name]));
// Commands without a DM flag: a "default" scope on them never produces a row.
const [PLAIN_A, PLAIN_B] = commandsWhere(
  (t) => t.directMessagePolicy !== 'separate-flag',
);
if (PLAIN_A == null || PLAIN_B == null) {
  throw new Error('need two commands without a separate DM flag');
}

type ChannelPermissions = RelationSettings['channelPermissions'];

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
const UNAVAILABLE: AdminChannelListView = {
  channels: [],
  unavailable: 'unreachable',
};

const SAVED_OK: SaveSettingsOutcome = {
  status: 'saved',
  version: 2,
  push: { ok: true },
};

type Props = Parameters<typeof ChannelPermissionsForm>[0];

const renderForm = (overrides: Partial<Props> = {}) => {
  const onSaved = vi.fn().mockResolvedValue(undefined);
  render(
    <ChannelPermissionsForm
      relationId="rel1"
      savedPermissions={[]}
      channelList={AVAILABLE}
      onSaved={onSaved}
      {...overrides}
    />,
  );
  return { onSaved, user: userEvent.setup() };
};

const scopeOf = (commandName: CommandName) =>
  screen.getByRole('combobox', { name: commandName });
const saveButton = () => screen.getByRole('button', { name: SAVE });
/** The block that holds one command's row and any error shown for it. */
const itemOf = (commandName: CommandName): HTMLElement => {
  const item = scopeOf(commandName).closest<HTMLElement>(
    '[data-testid="grw-chat-integration-permission-item"]',
  );
  if (item == null) {
    throw new Error(`no permission item for ${commandName}`);
  }
  return item;
};
const sentPermissions = (): ChannelPermissions => {
  const call = vi.mocked(saveSettingsFor).mock.calls[0];
  if (call == null) {
    throw new Error('saveSettingsFor was not called');
  }
  return call[1];
};

describe('ChannelPermissionsForm', () => {
  beforeEach(() => {
    vi.mocked(saveSettingsFor).mockReset();
    vi.mocked(saveSettingsFor).mockResolvedValue(SAVED_OK);
    mocks.toastSuccess.mockReset();
    mocks.toastWarning.mockReset();
    mocks.toastError.mockReset();
  });

  it('shows one row for each command in the vocabulary', () => {
    renderForm();

    const items = screen.getAllByTestId('grw-chat-integration-permission-item');
    expect(items).toHaveLength(ALL_COMMANDS.length);
    for (const commandName of ALL_COMMANDS) {
      expect(scopeOf(commandName)).toBeInTheDocument();
    }
  });

  describe('dirty state', () => {
    it('starts with Save disabled and no unsaved-changes notice', () => {
      renderForm({
        savedPermissions: [{ commandName: PLAIN_A, allowedChannels: 'all' }],
      });

      expect(saveButton()).toBeDisabled();
      expect(screen.queryByText(UNSAVED)).not.toBeInTheDocument();
    });

    it('enables Save and shows the notice on a change, and reverts both when the change is undone', async () => {
      const { user } = renderForm();

      await user.selectOptions(scopeOf(PLAIN_A), 'all');
      expect(saveButton()).toBeEnabled();
      expect(screen.getByText(UNSAVED)).toBeInTheDocument();

      await user.selectOptions(scopeOf(PLAIN_A), 'default');
      expect(saveButton()).toBeDisabled();
      expect(screen.queryByText(UNSAVED)).not.toBeInTheDocument();
    });
  });

  describe('validation', () => {
    it('blocks a save with an empty "listed" row and shows the error on that row only', async () => {
      const { user } = renderForm();

      await user.selectOptions(scopeOf(PLAIN_A), 'listed');
      await user.click(saveButton());

      expect(saveSettingsFor).not.toHaveBeenCalled();
      expect(
        within(itemOf(PLAIN_A)).getByText(NO_CHANNEL_SELECTED),
      ).toBeInTheDocument();
      expect(
        within(itemOf(PLAIN_B)).queryByText(NO_CHANNEL_SELECTED),
      ).not.toBeInTheDocument();
      expect(screen.getByText(UNSAVED)).toBeInTheDocument();
    });

    it('clears the error once the row changes', async () => {
      const { user } = renderForm();

      await user.selectOptions(scopeOf(PLAIN_A), 'listed');
      await user.click(saveButton());
      await user.selectOptions(scopeOf(PLAIN_A), 'all');

      expect(screen.queryByText(NO_CHANNEL_SELECTED)).not.toBeInTheDocument();
    });

    it('says channels cannot be chosen, not "choose one", when the list is unavailable', async () => {
      const { user } = renderForm({ channelList: UNAVAILABLE });

      await user.selectOptions(scopeOf(PLAIN_A), 'listed');
      await user.click(saveButton());

      expect(saveSettingsFor).not.toHaveBeenCalled();
      expect(
        within(itemOf(PLAIN_A)).getByText(CANNOT_CHOOSE),
      ).toBeInTheDocument();
      expect(screen.queryByText(NO_CHANNEL_SELECTED)).not.toBeInTheDocument();
    });
  });

  describe('what is sent', () => {
    it('does not send a row for a command set back to "default"', async () => {
      const { user } = renderForm({
        savedPermissions: [
          { commandName: PLAIN_A, allowedChannels: 'all' },
          { commandName: PLAIN_B, allowedChannels: 'none' },
        ],
      });

      await user.selectOptions(scopeOf(PLAIN_A), 'default');
      await user.click(saveButton());

      expect(saveSettingsFor).toHaveBeenCalledWith('rel1', expect.anything());
      expect(sentPermissions()).toEqual([
        { commandName: PLAIN_B, allowedChannels: 'none' },
      ]);
    });

    it('carries a stored direct-message permission untouched when another command changes', async () => {
      const [DM_COMMAND] = commandsWhere(
        (t) => t.directMessagePolicy === 'separate-flag',
      );
      if (DM_COMMAND == null) {
        throw new Error('need a command with a separate DM flag');
      }
      const { user } = renderForm({
        savedPermissions: [
          {
            commandName: DM_COMMAND,
            allowedChannels: 'none',
            allowedInDirectMessage: true,
          },
        ],
      });

      await user.selectOptions(scopeOf(PLAIN_A), 'all');
      await user.click(saveButton());

      expect(sentPermissions()).toEqual(
        expect.arrayContaining([
          {
            commandName: DM_COMMAND,
            allowedChannels: 'none',
            allowedInDirectMessage: true,
          },
          { commandName: PLAIN_A, allowedChannels: 'all' },
        ]),
      );
      expect(sentPermissions()).toHaveLength(2);
    });

    it('keeps saved listed channels unchanged when saving while the list is unavailable', async () => {
      const { user } = renderForm({
        channelList: UNAVAILABLE,
        savedPermissions: [
          {
            commandName: PLAIN_A,
            allowedChannels: [toNativeChannelId('C001')],
          },
        ],
      });

      await user.selectOptions(scopeOf(PLAIN_A), 'all');
      await user.selectOptions(scopeOf(PLAIN_A), 'listed');
      await user.selectOptions(scopeOf(PLAIN_B), 'none');
      await user.click(saveButton());

      expect(sentPermissions()).toEqual(
        expect.arrayContaining([
          { commandName: PLAIN_A, allowedChannels: ['C001'] },
          { commandName: PLAIN_B, allowedChannels: 'none' },
        ]),
      );
    });
  });

  describe('save result', () => {
    it('reports a plain success and hands over to the parent to rebuild', async () => {
      const { user, onSaved } = renderForm();

      await user.selectOptions(scopeOf(PLAIN_A), 'all');
      await user.click(saveButton());

      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        'chat_integration.save_result.saved',
      );
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('reports a save not yet reflected in the chat service with its own sentence', async () => {
      vi.mocked(saveSettingsFor).mockResolvedValue({
        ...SAVED_OK,
        push: { ok: false, reason: 'internal-detail' },
      });
      const { user, onSaved } = renderForm();

      await user.selectOptions(scopeOf(PLAIN_A), 'all');
      await user.click(saveButton());

      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
      expect(mocks.toastWarning).toHaveBeenCalledWith(
        'chat_integration.save_result.saved_not_yet_reflected',
      );
      expect(mocks.toastSuccess).not.toHaveBeenCalled();
    });

    it('does not report a failure when the save succeeded but the follow-up refresh rejects', async () => {
      const onSaved = vi.fn().mockRejectedValue(new Error('refresh failed'));
      const { user } = renderForm({ onSaved });

      await user.selectOptions(scopeOf(PLAIN_A), 'all');
      await user.click(saveButton());

      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        'chat_integration.save_result.saved',
      );
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('reports a failure by its error code, keeping the edits and Save available', async () => {
      vi.mocked(saveSettingsFor).mockRejectedValue([
        { code: 'save-conflict', message: 'server english must not appear' },
      ]);
      const { user, onSaved } = renderForm();

      await user.selectOptions(scopeOf(PLAIN_A), 'all');
      await user.click(saveButton());

      await waitFor(() =>
        expect(mocks.toastError).toHaveBeenCalledWith(
          'chat_integration.save_result.failure.save_conflict',
        ),
      );
      expect(onSaved).not.toHaveBeenCalled();
      expect(scopeOf(PLAIN_A)).toHaveValue('all');
      await waitFor(() => expect(saveButton()).toBeEnabled());
      expect(screen.getByText(UNSAVED)).toBeInTheDocument();
    });
  });
});
