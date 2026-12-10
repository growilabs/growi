import type { JSX } from 'react';
import { useTranslation } from 'next-i18next';

import { NotificationDestinationsSection } from '../NotificationDestinationsSection';
import { ChannelPermissionsSection } from '../permissions/ChannelPermissionsSection';

export interface ConnectionDetailsProps {
  readonly relationId: string;
  /** Asks the card to open the disconnect confirmation; nothing is disconnected here. */
  readonly onDisconnectRequested: () => void;
}

/** The body of an active connection's settings collapse. Both sections fetch on mount. */
export const ConnectionDetails = ({
  relationId,
  onDisconnectRequested,
}: ConnectionDetailsProps): JSX.Element => {
  const { t } = useTranslation('admin');

  return (
    <div>
      <ChannelPermissionsSection relationId={relationId} />
      <NotificationDestinationsSection relationId={relationId} />
      <div className="mt-3 pt-3 border-top">
        {/* Same key as the confirmation's button, so connection_lost.detail can quote one word. */}
        <button
          type="button"
          className="btn btn-outline-danger btn-sm d-inline-flex align-items-center"
          onClick={onDisconnectRequested}
        >
          <span
            className="material-symbols-outlined fs-5 me-1"
            aria-hidden="true"
          >
            link_off
          </span>
          {t('chat_integration.disconnect.confirm')}
        </button>
      </div>
    </div>
  );
};
