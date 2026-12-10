import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ChannelPickerModal } from './ChannelPickerModal';
import type { PickerChannel } from './channel-picker-rows';

// Returns the key itself; a `count` option is appended so the selected-count
// sentence can be asserted without depending on wording.
vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count == null ? key : `${key}:${options.count}`,
  }),
}));

const NOT_IN_LIST_MARK = 'chat_integration.channel.not_in_list_mark';
const SELECTED_COUNT = 'chat_integration.channel_picker.selected_count';

const CHANNELS: readonly PickerChannel[] = [
  { channelId: 'C001', channelName: 'general', isPrivate: false },
  { channelId: 'C002', channelName: 'random', isPrivate: false },
  { channelId: 'C003', channelName: 'dev-team', isPrivate: true },
];

type Props = Parameters<typeof ChannelPickerModal>[0];

const renderModal = (overrides: Partial<Props> = {}) => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const props: Props = {
    isOpen: true,
    title: 'Pick channels',
    channels: CHANNELS,
    selectedIds: [],
    onConfirm,
    onCancel,
    ...overrides,
  };
  const view = render(<ChannelPickerModal {...props} />);
  const rerenderWith = (next: Partial<Props>) =>
    view.rerender(<ChannelPickerModal {...props} {...next} />);
  return { onConfirm, onCancel, rerenderWith };
};

const checkbox = (name: RegExp) => screen.getByRole('checkbox', { name });

const confirmedIds = (onConfirm: ReturnType<typeof vi.fn>): string[] => {
  expect(onConfirm).toHaveBeenCalledTimes(1);
  return [...onConfirm.mock.calls[0][0]].sort();
};

describe('ChannelPickerModal', () => {
  it('shows the given title and every channel as "#name (id)", marking private ones', async () => {
    renderModal();

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Pick channels')).toBeInTheDocument();
    expect(checkbox(/^#general \(C001\)$/)).not.toBeChecked();
    expect(checkbox(/^#random \(C002\)$/)).not.toBeChecked();
    expect(
      checkbox(/^#dev-team \(C003\) chat_integration\.channel\.private_mark$/),
    ).not.toBeChecked();
  });

  it('filters, checks, and returns the chosen identifiers on Decide', async () => {
    const user = userEvent.setup();
    const { onConfirm, onCancel } = renderModal({ selectedIds: ['C001'] });

    await user.type(
      await screen.findByRole('textbox', {
        name: 'chat_integration.channel_picker.filter_label',
      }),
      'DEV',
    );
    expect(screen.queryByRole('checkbox', { name: /C002/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /C001/ })).toBeNull();

    await user.click(checkbox(/C003/));
    await user.click(
      screen.getByRole('button', {
        name: 'chat_integration.channel_picker.confirm',
      }),
    );

    expect(confirmedIds(onConfirm)).toEqual(['C001', 'C003']);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('shows the number of selected identifiers and updates it while checking', async () => {
    const user = userEvent.setup();
    renderModal({ selectedIds: ['C001', 'C_GONE'] });

    expect(await screen.findByText(`${SELECTED_COUNT}:2`)).toBeInTheDocument();

    await user.click(checkbox(/C002/));
    expect(screen.getByText(`${SELECTED_COUNT}:3`)).toBeInTheDocument();

    await user.click(checkbox(/C001/));
    expect(screen.getByText(`${SELECTED_COUNT}:2`)).toBeInTheDocument();
  });

  it('lists a selected identifier absent from the channels first, with the not-in-list mark, regardless of the filter', async () => {
    const user = userEvent.setup();
    renderModal({ selectedIds: ['C002', 'C_GONE'] });

    const boxes = await screen.findAllByRole('checkbox');
    expect(boxes[0]).toHaveAccessibleName(expect.stringContaining('C_GONE'));
    expect(boxes[0]).toHaveAccessibleName(
      expect.stringContaining(NOT_IN_LIST_MARK),
    );
    expect(boxes[0]).toBeChecked();
    expect(checkbox(/C002/)).toHaveAccessibleName(
      expect.not.stringContaining(NOT_IN_LIST_MARK),
    );

    await user.type(
      screen.getByRole('textbox', {
        name: 'chat_integration.channel_picker.filter_label',
      }),
      'general',
    );
    expect(checkbox(/C_GONE/)).toBeChecked();
  });

  it('excludes an unchecked not-in-list identifier from the result', async () => {
    const user = userEvent.setup();
    const { onConfirm } = renderModal({ selectedIds: ['C001', 'C_GONE'] });

    await user.click(await screen.findByRole('checkbox', { name: /C_GONE/ }));
    expect(checkbox(/C_GONE/)).not.toBeChecked();
    await user.click(
      screen.getByRole('button', {
        name: 'chat_integration.channel_picker.confirm',
      }),
    );

    expect(confirmedIds(onConfirm)).toEqual(['C001']);
  });

  it('discards the draft on Cancel: reopening shows the original selection', async () => {
    const user = userEvent.setup();
    const { onConfirm, onCancel, rerenderWith } = renderModal({
      selectedIds: ['C001'],
    });

    await user.click(await screen.findByRole('checkbox', { name: /C001/ }));
    await user.click(checkbox(/C002/));
    await user.click(
      screen.getByRole('button', {
        name: 'chat_integration.channel_picker.cancel',
      }),
    );

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    rerenderWith({ isOpen: false });
    rerenderWith({ isOpen: true });

    expect(await screen.findByRole('checkbox', { name: /C001/ })).toBeChecked();
    expect(checkbox(/C002/)).not.toBeChecked();
  });

  it('discards the draft on the close action', async () => {
    const user = userEvent.setup();
    const { onConfirm, onCancel, rerenderWith } = renderModal({
      selectedIds: ['C001'],
    });

    await user.click(await screen.findByRole('checkbox', { name: /C002/ }));
    await user.click(screen.getByRole('button', { name: /close/i }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    rerenderWith({ isOpen: false });
    rerenderWith({ isOpen: true });

    expect(
      await screen.findByRole('checkbox', { name: /C002/ }),
    ).not.toBeChecked();
    expect(checkbox(/C001/)).toBeChecked();
  });

  it('rebuilds the draft from the passed selection every time it opens', async () => {
    const user = userEvent.setup();
    const { rerenderWith } = renderModal({ selectedIds: ['C001'] });

    await user.click(await screen.findByRole('checkbox', { name: /C002/ }));
    await user.type(
      screen.getByRole('textbox', {
        name: 'chat_integration.channel_picker.filter_label',
      }),
      'random',
    );

    rerenderWith({ isOpen: false });
    rerenderWith({ isOpen: true, selectedIds: ['C003'] });

    expect(await screen.findByRole('checkbox', { name: /C003/ })).toBeChecked();
    expect(checkbox(/C001/)).not.toBeChecked();
    expect(checkbox(/C002/)).not.toBeChecked();
    expect(
      screen.getByRole('textbox', {
        name: 'chat_integration.channel_picker.filter_label',
      }),
    ).toHaveValue('');
  });

  it('keeps the in-progress draft when the passed selection changes while open', async () => {
    const user = userEvent.setup();
    const { onConfirm, rerenderWith } = renderModal({ selectedIds: ['C001'] });

    await user.click(await screen.findByRole('checkbox', { name: /C002/ }));
    rerenderWith({ selectedIds: ['C003'] });

    expect(checkbox(/C001/)).toBeChecked();
    expect(checkbox(/C002/)).toBeChecked();
    expect(checkbox(/C003/)).not.toBeChecked();

    await user.click(
      screen.getByRole('button', {
        name: 'chat_integration.channel_picker.confirm',
      }),
    );
    expect(confirmedIds(onConfirm)).toEqual(['C001', 'C002']);
  });
});
