import { toNativeChannelId } from '@growi/chat';
import { describe, expect, it } from 'vitest';

import {
  buildPickerRows,
  type PickerChannel,
  type PickerRow,
} from './channel-picker-rows';

const channel = (
  id: string,
  name: string,
  isPrivate = false,
): PickerChannel => ({
  channelId: toNativeChannelId(id),
  channelName: name,
  isPrivate,
});

const CHANNELS: readonly PickerChannel[] = [
  channel('C001', 'General'),
  channel('C002', 'random'),
  channel('C003', 'dev-team', true),
];

const listedIds = (rows: readonly PickerRow[]): string[] =>
  rows.flatMap((row) => (row.kind === 'listed' ? [row.channel.channelId] : []));

describe('buildPickerRows', () => {
  it('lists every channel in order when the filter is empty', () => {
    const rows = buildPickerRows(CHANNELS, [], '');

    expect(listedIds(rows)).toEqual(['C001', 'C002', 'C003']);
  });

  it('marks only the selected channels as checked', () => {
    const rows = buildPickerRows(CHANNELS, [toNativeChannelId('C002')], '');

    expect(rows.map((r) => r.kind === 'listed' && r.checked)).toEqual([
      false,
      true,
      false,
    ]);
  });

  it('filters by channel name, ignoring case', () => {
    const rows = buildPickerRows(CHANNELS, [], 'GENERAL');

    expect(listedIds(rows)).toEqual(['C001']);
  });

  it('filters by channel id, ignoring case', () => {
    const rows = buildPickerRows(CHANNELS, [], 'c003');

    expect(listedIds(rows)).toEqual(['C003']);
  });

  it('matches a substring anywhere in the name', () => {
    const rows = buildPickerRows(CHANNELS, [], 'team');

    expect(listedIds(rows)).toEqual(['C003']);
  });

  it('returns no listed rows when nothing matches', () => {
    expect(buildPickerRows(CHANNELS, [], 'zzz')).toEqual([]);
  });

  it('puts a selected id absent from the list at the head as a missing row', () => {
    const gone = toNativeChannelId('C999');
    const rows = buildPickerRows(
      CHANNELS,
      [toNativeChannelId('C002'), gone],
      '',
    );

    expect(rows[0]).toEqual({ kind: 'missing', channelId: 'C999' });
    expect(listedIds(rows)).toEqual(['C001', 'C002', 'C003']);
  });

  it('keeps missing rows at the head regardless of the filter', () => {
    const gone = toNativeChannelId('C999');
    const rows = buildPickerRows(CHANNELS, [gone], 'random');

    expect(rows.map((r) => r.kind)).toEqual(['missing', 'listed']);
    expect(rows[0]).toEqual({ kind: 'missing', channelId: 'C999' });
  });

  it('emits a missing row once for a duplicated selected id', () => {
    const gone = toNativeChannelId('C999');
    const rows = buildPickerRows(CHANNELS, [gone, gone], '');

    expect(rows.filter((r) => r.kind === 'missing')).toHaveLength(1);
  });

  it('does not mutate its inputs', () => {
    const channels = [...CHANNELS];
    const selected = [toNativeChannelId('C002'), toNativeChannelId('C999')];
    const snapshot = structuredClone({ channels, selected });

    buildPickerRows(channels, selected, 'random');

    expect({ channels, selected }).toEqual(snapshot);
  });
});
