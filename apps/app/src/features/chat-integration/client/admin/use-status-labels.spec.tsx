import { renderHook } from '@testing-library/react';

import { useStatusLabels } from './use-status-labels';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe('useStatusLabels', () => {
  it.each([
    ['active', 'chat_integration.status.active'],
    ['unpaired', 'chat_integration.status.unpaired'],
    ['connection-lost', 'chat_integration.status.connection_lost'],
  ] as const)('describes the relation badge %s with its key', (badge, key) => {
    const { result } = renderHook(() => useStatusLabels());
    expect(result.current.describeRelationBadge(badge)).toBe(key);
  });

  it.each([
    ['connected', 'chat_integration.health.connected'],
    ['reconnecting', 'chat_integration.health.reconnecting'],
    ['failed', 'chat_integration.health.failed'],
    ['not-applicable', 'chat_integration.health.not_applicable'],
  ])('describes the connection health %s with its key', (health, key) => {
    const { result } = renderHook(() => useStatusLabels());
    expect(result.current.describeConnectionHealth(health)).toBe(key);
  });

  it.each([
    'brand-new-health',
    'constructor',
    '',
  ])('returns the received health %j unchanged when unknown', (health) => {
    const { result } = renderHook(() => useStatusLabels());
    expect(result.current.describeConnectionHealth(health)).toBe(health);
  });
});
