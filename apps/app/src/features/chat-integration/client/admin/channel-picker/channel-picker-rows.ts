export interface PickerChannel {
  readonly channelId: string;
  readonly channelName: string;
  readonly isPrivate: boolean;
}

export type PickerRow =
  | {
      readonly kind: 'listed';
      readonly channel: PickerChannel;
      readonly checked: boolean;
    }
  | { readonly kind: 'missing'; readonly channelId: string };

const matchesFilter = (channel: PickerChannel, needle: string): boolean =>
  channel.channelName.toLowerCase().includes(needle) ||
  channel.channelId.toLowerCase().includes(needle);

/**
 * Selected ids that are absent from `channels` come first as `missing` rows and
 * ignore `filter`, so a filter can never hide a selection that still exists.
 */
export const buildPickerRows = (
  channels: readonly PickerChannel[],
  selectedIds: readonly string[],
  filter: string,
): readonly PickerRow[] => {
  const selected = new Set(selectedIds);
  const listedIds = new Set(channels.map((c) => c.channelId));
  const needle = filter.toLowerCase();

  const missingRows: readonly PickerRow[] = [...selected]
    .filter((id) => !listedIds.has(id))
    .map((channelId) => ({ kind: 'missing', channelId }));

  const listedRows: readonly PickerRow[] = channels
    .filter((channel) => matchesFilter(channel, needle))
    .map((channel) => ({
      kind: 'listed',
      channel,
      checked: selected.has(channel.channelId),
    }));

  return [...missingRows, ...listedRows];
};
