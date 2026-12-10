import { type JSX, useCallback } from 'react';
import useSWR from 'swr';

import { fetchEncryptionStatus, fetchRelations } from './api';
import { ConnectionList } from './connections';
import { EncryptionKeyWarning } from './EncryptionKeyWarning';
import { PairingSection } from './pairing/PairingSection';
import type { AdminRelationListItem, EncryptionStatus } from './types';

export const AdminChatIntegration = (): JSX.Element => {
  const { data: encryptionStatus } = useSWR<EncryptionStatus>(
    'chat-integration-admin-encryption-status',
    fetchEncryptionStatus,
  );
  const { data: relations, mutate: mutateRelations } = useSWR<
    AdminRelationListItem[]
  >('chat-integration-admin-relations', fetchRelations);

  // Pairing and disconnecting both change the list, so both re-read it.
  const reloadRelations = useCallback(() => {
    mutateRelations();
  }, [mutateRelations]);

  return (
    <div data-testid="grw-chat-integration-admin">
      <EncryptionKeyWarning status={encryptionStatus} />
      <PairingSection
        encryptionConfigured={encryptionStatus?.configured ?? false}
        onPaired={reloadRelations}
      />
      {/* Passed as-is: `undefined` means still loading, so no empty state flashes. */}
      <ConnectionList
        relations={relations}
        encryptionConfigured={encryptionStatus?.configured}
        onDisconnected={reloadRelations}
      />
    </div>
  );
};

AdminChatIntegration.displayName = 'AdminChatIntegration';
