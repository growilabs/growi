import type { JSX } from 'react';
import { useTranslation } from 'next-i18next';

import { InlineMarkupText } from './InlineMarkupText';
import type { EncryptionStatus } from './types';

const ENCRYPTION_KEY_ENV_NAME = 'CHAT_INTEGRATION_KEY_ENCRYPTION_KEY';
const ENCRYPTION_KEY_GENERATION_ENV_NAME =
  'CHAT_INTEGRATION_KEY_ENCRYPTION_KEY_GENERATION';
const GENERATE_KEY_COMMAND = 'openssl rand -base64 32';

/**
 * Shown at the top of the screen while the encryption key this feature needs
 * is missing or malformed. The key protects the private keys GROWI signs
 * with, so without it a new connection cannot be added and a stored private
 * key cannot be decrypted either. Nothing is shown until the status has
 * loaded, so a configured screen never flashes the warning.
 */
export const EncryptionKeyWarning = ({
  status,
}: {
  status: EncryptionStatus | undefined;
}): JSX.Element | null => {
  const { t } = useTranslation('admin');

  if (status == null || status.configured) {
    return null;
  }

  const describeProblem = (): string => {
    switch (status.reason) {
      case 'invalid-key':
        return t('chat_integration.encryption_warning.reason_invalid_key', {
          name: ENCRYPTION_KEY_ENV_NAME,
        });
      case 'invalid-generation':
        return t(
          'chat_integration.encryption_warning.reason_invalid_generation',
          { name: ENCRYPTION_KEY_GENERATION_ENV_NAME },
        );
      default:
        return t('chat_integration.encryption_warning.reason_unset', {
          name: ENCRYPTION_KEY_ENV_NAME,
        });
    }
  };
  const needsNewKey = status.reason !== 'invalid-generation';

  return (
    <div
      className="alert alert-danger mb-4"
      role="alert"
      data-testid="grw-chat-integration-encryption-warning"
    >
      <h3 className="alert-heading h5">
        {t('chat_integration.encryption_warning.title')}
      </h3>
      <p className="mb-2">
        {t('chat_integration.encryption_warning.description')}
      </p>
      <p className="mb-2">
        <InlineMarkupText text={describeProblem()} />
      </p>
      {needsNewKey && (
        <p className="mb-2">
          {t('chat_integration.encryption_warning.generate_hint')}{' '}
          <code>{GENERATE_KEY_COMMAND}</code>
        </p>
      )}
      <p className="mb-0">{t('chat_integration.encryption_warning.restart')}</p>
    </div>
  );
};
