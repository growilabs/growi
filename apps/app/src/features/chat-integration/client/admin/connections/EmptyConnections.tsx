import type { JSX } from 'react';
import { useTranslation } from 'next-i18next';

export interface EmptyConnectionsProps {
  readonly encryptionConfigured: boolean;
}

export const EmptyConnections = ({
  encryptionConfigured,
}: EmptyConnectionsProps): JSX.Element => {
  const { t } = useTranslation('admin');

  // Without the key a connection cannot be added, so do not point at "Add connection".
  return (
    <p className="text-muted">
      {encryptionConfigured
        ? t('chat_integration.connections.empty')
        : t(
            'chat_integration.pairing_failure.key_encryption_unconfigured.title',
          )}
    </p>
  );
};
