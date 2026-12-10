import type { ChannelInventory } from '@growi/chat';

import { loadChannelInventory } from '../channel-inventory';

export type AdminChannelListView =
  | {
      readonly channels: ChannelInventory['channels'];
      readonly unavailable: null;
    }
  | { readonly channels: readonly []; readonly unavailable: string };

/**
 * The channel list of one relation, for screens that read it on its own.
 *
 * A proxy that cannot answer is a value (`unavailable` carries the reason),
 * not an error: the screen stays usable without the list. Going through
 * `loadChannelInventory` keeps the stored destination names refreshed on
 * every read.
 */
export const buildAdminChannelListView = async (
  relationId: string,
): Promise<AdminChannelListView> => {
  const inventory = await loadChannelInventory(relationId);
  return inventory.ok
    ? { channels: inventory.response.channels, unavailable: null }
    : { channels: [], unavailable: inventory.reason };
};
