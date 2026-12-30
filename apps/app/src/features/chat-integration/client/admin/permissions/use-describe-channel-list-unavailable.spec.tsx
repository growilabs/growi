import { renderHook } from '@testing-library/react';

import { useDescribeChannelListUnavailable } from './use-describe-channel-list-unavailable';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const REASON_PREFIX = 'chat_integration.permissions.list_unavailable.reason.';

const renderDescribe = () =>
  renderHook(() => useDescribeChannelListUnavailable()).result.current;

describe('useDescribeChannelListUnavailable', () => {
  it.each([
    ['unknown-relation', 'unknown_relation'],
    ['no-signing-key', 'no_signing_key'],
    ['unreachable', 'unreachable'],
    ['rejected', 'rejected'],
    ['http-error', 'http_error'],
    ['malformed-response', 'malformed_response'],
  ])('maps the known reason %s to its own sentence', (reason, keySuffix) => {
    expect(renderDescribe()(reason)).toBe(`${REASON_PREFIX}${keySuffix}`);
  });

  it('falls back to a generic sentence for an unknown reason, never echoing it', () => {
    const sentence = renderDescribe()('something-new');

    expect(sentence).toBe(`${REASON_PREFIX}generic`);
    expect(sentence).not.toContain('something-new');
  });
});
