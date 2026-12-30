import { useTranslation } from 'next-i18next';

import type { PairingFailure } from './types';

type PairingFailureView = {
  readonly title: string;
  /** Things the administrator can check or do next, in order. */
  readonly steps: readonly string[];
};

export const usePairingFailureView = (): ((
  failure: PairingFailure,
) => PairingFailureView) => {
  const { t } = useTranslation('admin');

  return (failure) => {
    switch (failure.status) {
      case 'code-expired':
        return {
          title: t('chat_integration.pairing_failure.code_expired.title'),
          steps: [
            t('chat_integration.pairing_failure.code_expired.step_reissue'),
          ],
        };
      case 'ownership-unverified':
        // The proxy's detail is deliberately unused: it would assert one cause among several.
        return {
          title: t(
            'chat_integration.pairing_failure.ownership_unverified.title',
          ),
          steps: [
            t(
              'chat_integration.pairing_failure.ownership_unverified.step_reachable_url',
            ),
            t(
              'chat_integration.pairing_failure.ownership_unverified.step_running_and_certificate',
            ),
            t(
              'chat_integration.pairing_failure.ownership_unverified.step_allow_list',
            ),
          ],
        };
      case 'call-failed':
        return {
          title: t('chat_integration.pairing_failure.call_failed.title', {
            reason: failure.reason,
          }),
          steps: [
            t('chat_integration.pairing_failure.call_failed.step_check_url'),
            t(
              'chat_integration.pairing_failure.call_failed.step_check_running',
            ),
          ],
        };
      case 'already-paired':
        // The unregister step is always listed: the proxy's detail cannot tell which workspace is meant.
        return {
          title: t('chat_integration.pairing_failure.already_paired.title'),
          steps: [
            t(
              'chat_integration.pairing_failure.already_paired.step_check_list',
            ),
            t(
              'chat_integration.pairing_failure.already_paired.step_unregister',
            ),
          ],
        };
      case 'relation-already-known':
        return {
          title: t(
            'chat_integration.pairing_failure.relation_already_known.title',
          ),
          steps: [
            t(
              'chat_integration.pairing_failure.relation_already_known.step_check_list',
            ),
          ],
        };
      case 'key-encryption-unconfigured':
        return {
          title: t(
            'chat_integration.pairing_failure.key_encryption_unconfigured.title',
          ),
          steps: [
            t(
              'chat_integration.pairing_failure.key_encryption_unconfigured.step_follow_notice',
            ),
          ],
        };
      default: {
        const unreachable: never = failure;
        return unreachable;
      }
    }
  };
};
