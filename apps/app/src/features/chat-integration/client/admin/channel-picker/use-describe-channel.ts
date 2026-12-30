import { useTranslation } from 'next-i18next';

import type { PickerChannel } from './channel-picker-rows';

/** "#general (C0123ABCDEF)" plus a private marker in the display language. */
export const useDescribeChannel = (): ((channel: PickerChannel) => string) => {
  const { t } = useTranslation('admin');

  return (channel) => {
    const base = `#${channel.channelName} (${channel.channelId})`;
    return channel.isPrivate
      ? `${base} ${t('chat_integration.channel.private_mark')}`
      : base;
  };
};
