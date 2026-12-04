import {
  COMMAND_NAMES,
  COMMAND_TRAITS,
  type CommandName,
  toNativeChannelId,
} from '@growi/chat';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { PickerChannel } from '../channel-picker';
import { PermissionRow } from './PermissionRow';
import { type CommandFormState, defaultBehaviorOf } from './permission-form';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count == null ? key : `${key}:${options.count}`,
  }),
}));

const NOT_IN_LIST_MARK = 'chat_integration.channel.not_in_list_mark';
const CHOOSE_CHANNELS = 'chat_integration.permissions.choose_channels';
const UNAVAILABLE_HINT = 'chat_integration.permissions.list_unavailable_hint';
const DEFAULT_ALLOW = 'chat_integration.permissions.scope.default_allow';
const DEFAULT_DENY = 'chat_integration.permissions.scope.default_deny';
const CREATES_PAGES_NOTICE =
  'chat_integration.permissions.creates_pages_notice';
const ALLOW_IN_DM = 'chat_integration.permissions.allow_in_direct_message';

const ALL_COMMANDS: readonly CommandName[] = Object.values(COMMAND_NAMES);
const findCommand = (
  predicate: (traits: (typeof COMMAND_TRAITS)[CommandName]) => boolean,
): CommandName => {
  const found = ALL_COMMANDS.find((name) => predicate(COMMAND_TRAITS[name]));
  if (found == null) {
    throw new Error('no command with the requested trait');
  }
  return found;
};
const WRITE_COMMAND = findCommand((t) => t.writes);
const READ_COMMAND = findCommand((t) => !t.writes);
const CREATES_PAGES_COMMAND = findCommand((t) => t.mayCreatePages);
const PLAIN_COMMAND = findCommand(
  (t) => !t.mayCreatePages && t.directMessagePolicy !== 'separate-flag',
);
const DM_COMMAND = findCommand(
  (t) => t.directMessagePolicy === 'separate-flag',
);

const CHANNELS: readonly PickerChannel[] = [
  { channelId: 'C001', channelName: 'general', isPrivate: false },
  { channelId: 'C002', channelName: 'random', isPrivate: false },
];

const stateOf = (
  overrides: Partial<CommandFormState> = {},
): CommandFormState => ({
  scope: 'default',
  channelIds: [],
  allowedInDirectMessage: false,
  ...overrides,
});

type Props = Parameters<typeof PermissionRow>[0];

const renderRow = (overrides: Partial<Props> = {}) => {
  const onChange = vi.fn();
  const props: Props = {
    commandName: READ_COMMAND,
    state: stateOf(),
    channels: CHANNELS,
    channelListUnavailable: null,
    onChange,
    ...overrides,
  };
  render(<PermissionRow {...props} />);
  return { onChange, props };
};

const scopeSelect = () => screen.getByRole('combobox');
const optionTexts = () =>
  within(scopeSelect())
    .getAllByRole('option')
    .map((o) => o.textContent);

describe('PermissionRow', () => {
  it('shows the command name as-is and offers the four scope choices', () => {
    renderRow({ commandName: READ_COMMAND });

    expect(screen.getByText(READ_COMMAND)).toBeInTheDocument();
    expect(
      within(scopeSelect())
        .getAllByRole('option')
        .map((o) => o.getAttribute('value')),
    ).toEqual(['default', 'all', 'listed', 'none']);
  });

  it('words the default item differently for a write command and a read command', () => {
    expect(defaultBehaviorOf(WRITE_COMMAND)).not.toBe(
      defaultBehaviorOf(READ_COMMAND),
    );

    const { unmount } = render(
      <PermissionRow
        commandName={READ_COMMAND}
        state={stateOf()}
        channels={CHANNELS}
        channelListUnavailable={null}
        onChange={vi.fn()}
      />,
    );
    const readTexts = optionTexts();
    unmount();
    renderRow({ commandName: WRITE_COMMAND });
    const writeTexts = optionTexts();

    expect(readTexts[0]).toBe(DEFAULT_ALLOW);
    expect(writeTexts[0]).toBe(DEFAULT_DENY);
  });

  it('reports a scope change as a new state, leaving the given one untouched', async () => {
    const user = userEvent.setup();
    const state = stateOf({ channelIds: [toNativeChannelId('C001')] });
    const { onChange } = renderRow({ state });

    await user.selectOptions(scopeSelect(), 'all');

    const next = onChange.mock.calls[0][0];
    expect(next).toEqual({ ...state, scope: 'all' });
    expect(next).not.toBe(state);
    expect(state.scope).toBe('default');
  });

  describe('scope "listed"', () => {
    it('lists the chosen channels and marks an identifier absent from the list', () => {
      renderRow({
        state: stateOf({
          scope: 'listed',
          channelIds: [toNativeChannelId('C001'), toNativeChannelId('C999')],
        }),
      });

      expect(screen.getByText(/^#general \(C001\)$/)).toBeInTheDocument();
      const missing = screen
        .getAllByRole('listitem')
        .find((li) => li.textContent?.includes('C999'));
      if (missing == null) {
        throw new Error('row for C999 not rendered');
      }
      expect(within(missing).getByText(NOT_IN_LIST_MARK)).toBeInTheDocument();
      expect(screen.getAllByText(NOT_IN_LIST_MARK)).toHaveLength(1);
    });

    it('shows no channel list and no choose button for other scopes', () => {
      renderRow({
        state: stateOf({
          scope: 'all',
          channelIds: [toNativeChannelId('C001')],
        }),
      });

      expect(screen.queryByText(/C001/)).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: CHOOSE_CHANNELS }),
      ).not.toBeInTheDocument();
    });

    it('reports the channels decided in the modal as a new state', async () => {
      const user = userEvent.setup();
      const state = stateOf({
        scope: 'listed',
        channelIds: [toNativeChannelId('C001')],
      });
      const { onChange } = renderRow({ state });

      await user.click(screen.getByRole('button', { name: CHOOSE_CHANNELS }));
      const dialog = await screen.findByRole('dialog');
      await user.click(
        within(dialog).getByRole('checkbox', { name: /^#random \(C002\)$/ }),
      );
      await user.click(
        within(dialog).getByRole('button', {
          name: 'chat_integration.channel_picker.confirm',
        }),
      );

      expect(onChange).toHaveBeenCalledTimes(1);
      const next = onChange.mock.calls[0][0];
      expect(next.scope).toBe('listed');
      expect([...next.channelIds].sort()).toEqual(['C001', 'C002']);
      expect(next).not.toBe(state);
      expect(state.channelIds).toEqual(['C001']);
    });

    it('does not report anything when the modal is cancelled', async () => {
      const user = userEvent.setup();
      const { onChange } = renderRow({
        state: stateOf({
          scope: 'listed',
          channelIds: [toNativeChannelId('C001')],
        }),
      });

      await user.click(screen.getByRole('button', { name: CHOOSE_CHANNELS }));
      const dialog = await screen.findByRole('dialog');
      await user.click(
        within(dialog).getByRole('button', {
          name: 'chat_integration.channel_picker.cancel',
        }),
      );

      expect(onChange).not.toHaveBeenCalled();
    });
  });

  describe('when the channel list is unavailable', () => {
    const REASON = 'malformed-response';
    const unavailableProps: Partial<Props> = {
      channels: [],
      channelListUnavailable: REASON,
      state: stateOf({
        scope: 'listed',
        channelIds: [toNativeChannelId('C001')],
      }),
    };

    it('keeps "listed" selectable, disables only the choose button, and explains it with the hint', async () => {
      const user = userEvent.setup();
      const { onChange } = renderRow(unavailableProps);

      expect(
        within(scopeSelect())
          .getAllByRole('option')
          .every((o) => !(o as HTMLOptionElement).disabled),
      ).toBe(true);
      expect(scopeSelect()).toBeEnabled();
      const chooseButton = screen.getByRole('button', {
        name: CHOOSE_CHANNELS,
      });
      expect(chooseButton).toBeDisabled();
      expect(chooseButton).toHaveAccessibleDescription(UNAVAILABLE_HINT);
      expect(screen.getByText(UNAVAILABLE_HINT)).toBeInTheDocument();
      // The raw server reason is shown (as a sentence) by the section, not the row.
      expect(screen.queryByText(REASON)).not.toBeInTheDocument();

      await user.selectOptions(scopeSelect(), 'none');
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({ scope: 'none' }),
      );
    });

    it('shows identifiers only, without the "not in list" mark', () => {
      renderRow(unavailableProps);

      expect(screen.getByText(/C001/)).toBeInTheDocument();
      expect(screen.queryByText(NOT_IN_LIST_MARK)).not.toBeInTheDocument();
    });

    it('shows no hint when the scope is not "listed"', () => {
      renderRow({ ...unavailableProps, state: stateOf({ scope: 'all' }) });

      expect(screen.queryByText(UNAVAILABLE_HINT)).not.toBeInTheDocument();
    });
  });

  describe('notice and direct-message field', () => {
    it('shows the creates-pages notice only for a command that may create pages', () => {
      const { unmount } = render(
        <PermissionRow
          commandName={CREATES_PAGES_COMMAND}
          state={stateOf()}
          channels={CHANNELS}
          channelListUnavailable={null}
          onChange={vi.fn()}
        />,
      );
      expect(screen.getByText(CREATES_PAGES_NOTICE)).toBeInTheDocument();
      unmount();

      renderRow({ commandName: PLAIN_COMMAND });
      expect(screen.queryByText(CREATES_PAGES_NOTICE)).not.toBeInTheDocument();
      expect(
        screen.queryByRole('checkbox', { name: ALLOW_IN_DM }),
      ).not.toBeInTheDocument();
    });

    it('shows the direct-message field checked exactly when the state allows it', () => {
      const { unmount } = render(
        <PermissionRow
          commandName={DM_COMMAND}
          state={stateOf({ allowedInDirectMessage: true })}
          channels={CHANNELS}
          channelListUnavailable={null}
          onChange={vi.fn()}
        />,
      );
      expect(screen.getByRole('checkbox', { name: ALLOW_IN_DM })).toBeChecked();
      unmount();

      renderRow({ commandName: DM_COMMAND, state: stateOf() });
      expect(
        screen.getByRole('checkbox', { name: ALLOW_IN_DM }),
      ).not.toBeChecked();
    });

    it('reports a direct-message checkbox change through onChange as a new state', async () => {
      const user = userEvent.setup();
      const state = stateOf();
      const { onChange } = renderRow({ commandName: DM_COMMAND, state });

      await user.click(screen.getByRole('checkbox', { name: ALLOW_IN_DM }));

      expect(onChange).toHaveBeenCalledTimes(1);
      const next = onChange.mock.calls[0][0];
      expect(next).toEqual({ ...state, allowedInDirectMessage: true });
      expect(next).not.toBe(state);
    });
  });
});
