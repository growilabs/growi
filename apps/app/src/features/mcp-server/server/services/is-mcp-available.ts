import { configManager } from '~/server/service/config-manager';

export const isMcpAvailable = (): boolean => {
  const siteUrl = configManager.getConfig('app:siteUrl');
  return (
    configManager.getConfig('app:mcpEnabled') &&
    siteUrl != null &&
    siteUrl !== ''
  );
};
