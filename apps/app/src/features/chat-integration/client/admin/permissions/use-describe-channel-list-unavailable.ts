import { useTranslation } from 'next-i18next';

/** Why the channel list could not be read, as a sentence; never the raw reason. */
export const useDescribeChannelListUnavailable = (): ((
  reason: string,
) => string) => {
  const { t } = useTranslation('admin');

  // Keyed by the server's `ProxyCallFailure` kinds (server/proxy-client.ts),
  // repeated here because client code cannot import that server module. Each
  // `t` call takes a literal key so the i18n audit can see it.
  const sentences = new Map<string, () => string>([
    [
      'unknown-relation',
      () =>
        t(
          'chat_integration.permissions.list_unavailable.reason.unknown_relation',
        ),
    ],
    [
      'no-signing-key',
      () =>
        t(
          'chat_integration.permissions.list_unavailable.reason.no_signing_key',
        ),
    ],
    [
      'unreachable',
      () =>
        t('chat_integration.permissions.list_unavailable.reason.unreachable'),
    ],
    [
      'rejected',
      () => t('chat_integration.permissions.list_unavailable.reason.rejected'),
    ],
    [
      'http-error',
      () =>
        t('chat_integration.permissions.list_unavailable.reason.http_error'),
    ],
    [
      'malformed-response',
      () =>
        t(
          'chat_integration.permissions.list_unavailable.reason.malformed_response',
        ),
    ],
  ]);

  return (reason) =>
    sentences.get(reason)?.() ??
    t('chat_integration.permissions.list_unavailable.reason.generic');
};
