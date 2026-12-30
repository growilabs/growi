import { useTranslation } from 'next-i18next';

import type { RelationBadge } from './relation-connection-state';

type UseStatusLabelsResult = {
  readonly describeRelationBadge: (badge: RelationBadge) => string;
  readonly describeConnectionHealth: (health: string) => string;
};

export const useStatusLabels = (): UseStatusLabelsResult => {
  const { t } = useTranslation('admin');

  const badgeLabels = new Map<string, () => string>([
    ['active', () => t('chat_integration.status.active')],
    ['unpaired', () => t('chat_integration.status.unpaired')],
    ['connection-lost', () => t('chat_integration.status.connection_lost')],
  ]);

  const healthLabels = new Map<string, () => string>([
    ['connected', () => t('chat_integration.health.connected')],
    ['reconnecting', () => t('chat_integration.health.reconnecting')],
    ['failed', () => t('chat_integration.health.failed')],
    ['not-applicable', () => t('chat_integration.health.not_applicable')],
  ]);

  return {
    describeRelationBadge: (badge) => badgeLabels.get(badge)?.() ?? badge,
    describeConnectionHealth: (health) =>
      healthLabels.get(health)?.() ?? health,
  };
};
