import type { JSX } from 'react';

import type { AdminRelationListItem } from '../types';
import { ConnectionCard } from './ConnectionCard';
import { EmptyConnections } from './EmptyConnections';
import { sortRelations } from './sort-relations';

export interface ConnectionListProps {
  /** `undefined` while the list is loading. */
  readonly relations: readonly AdminRelationListItem[] | undefined;
  /** `undefined` while the encryption-key status is unknown. */
  readonly encryptionConfigured: boolean | undefined;
  /** Called after a card's disconnect succeeds, so the owner can reload the list. */
  readonly onDisconnected: () => void;
}

export const ConnectionList = ({
  relations,
  encryptionConfigured,
  onDisconnected,
}: ConnectionListProps): JSX.Element | null => {
  if (relations == null) {
    return null;
  }

  if (relations.length === 0) {
    // Wait for the key status too, so the message does not flip right after appearing.
    return encryptionConfigured == null ? null : (
      <EmptyConnections encryptionConfigured={encryptionConfigured} />
    );
  }

  return (
    // align-items-start: opening one card's collapse must not stretch its neighbour.
    <div className="row align-items-start">
      {sortRelations(relations).map((relation) => (
        <div key={relation.relationId} className="col-12 col-xl-6 mb-3">
          <ConnectionCard relation={relation} onDisconnected={onDisconnected} />
        </div>
      ))}
    </div>
  );
};
