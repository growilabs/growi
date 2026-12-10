import { type JSX, useCallback, useId, useState } from 'react';
import type { CapabilityReport, ConnectionStatusView } from '@growi/chat';
import { useTranslation } from 'next-i18next';
import { Collapse } from 'reactstrap';
import useSWR from 'swr';

import {
  UNPAIRED_RETENTION_DAYS,
  UNPAIRED_RETENTION_MS,
} from '../../../unpaired-retention';
import { fetchCapabilitiesFor, fetchConnectionStatusFor } from '../api';
import { InlineMarkupText } from '../InlineMarkupText';
import {
  deriveRelationBadge,
  type RelationBadge,
} from '../relation-connection-state';
import type { AdminRelationListItem } from '../types';
import { useCapabilityLabels } from '../use-capability-labels';
import { useStatusLabels } from '../use-status-labels';
import { CapabilityReportTable } from './CapabilityReportTable';
import { ConnectionDetails } from './ConnectionDetails';
import { DisconnectModal } from './DisconnectModal';

const BADGE_CLASS: Readonly<Record<RelationBadge, string>> = {
  active: 'text-bg-success',
  unpaired: 'text-bg-secondary',
  'connection-lost': 'text-bg-danger',
};

const describeRemovalDate = (unpairedAt: string): string =>
  new Date(new Date(unpairedAt).getTime() + UNPAIRED_RETENTION_MS)
    .toISOString()
    .slice(0, 10);

export interface ConnectionCardProps {
  readonly relation: AdminRelationListItem;
  /** Called after a successful disconnect, so the list can be reloaded. */
  readonly onDisconnected: () => void;
}

export const ConnectionCard = ({
  relation,
  onDisconnected,
}: ConnectionCardProps): JSX.Element => {
  const { t } = useTranslation('admin');
  const { describeRelationBadge, describeConnectionHealth } = useStatusLabels();
  const { describePlatform } = useCapabilityLabels();
  const detailsId = useId();
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  // The details are mounted on the first open and stay mounted, so edits survive closing.
  const [hasOpenedDetails, setHasOpenedDetails] = useState(false);
  const [isDisconnectOpen, setIsDisconnectOpen] = useState(false);

  const isActive = relation.state === 'active';
  const name = relation.label ?? relation.workspaceName;

  const { data: capabilities, error: capabilitiesError } =
    useSWR<CapabilityReport>(
      isActive
        ? `chat-integration-admin-capabilities-${relation.relationId}`
        : null,
      isActive ? fetchCapabilitiesFor(relation.relationId) : null,
    );

  const { data: connectionStatus, error: connectionStatusError } =
    useSWR<ConnectionStatusView>(
      isActive
        ? `chat-integration-admin-connection-status-${relation.relationId}`
        : null,
      isActive ? fetchConnectionStatusFor(relation.relationId) : null,
      { refreshInterval: 15000 },
    );

  const badge = deriveRelationBadge(relation.state, connectionStatusError);
  const isConnectionLost = badge === 'connection-lost';

  const toggleDetails = useCallback(() => {
    setHasOpenedDetails(true);
    setIsDetailsOpen((prev) => !prev);
  }, []);
  const openDisconnect = useCallback(() => setIsDisconnectOpen(true), []);
  const closeDisconnect = useCallback(() => setIsDisconnectOpen(false), []);

  return (
    <div
      className="card p-3 mb-3"
      data-testid="grw-chat-integration-relation-row"
    >
      <div className="d-flex justify-content-between align-items-center mb-2">
        <div className="d-flex align-items-baseline">
          <strong className="fs-5">{name}</strong>
          <span className="text-muted ms-2">
            {describePlatform(relation.platform)}
          </span>
        </div>
        <span className={`badge ${BADGE_CLASS[badge]}`}>
          {describeRelationBadge(badge)}
        </span>
      </div>

      {!isActive && (
        <>
          {relation.unpairedAt != null && (
            <p className="text-muted small mb-2">
              {t('chat_integration.card.removal_date', {
                date: describeRemovalDate(relation.unpairedAt),
                days: UNPAIRED_RETENTION_DAYS,
              })}
            </p>
          )}
          <p className="mb-0">
            <InlineMarkupText
              text={t('chat_integration.card.reconnect_steps')}
            />
          </p>
        </>
      )}

      {isActive && (
        <>
          <div className="mb-2">
            <span className="fw-bold me-2">
              {t('chat_integration.card.connection_status')}
            </span>
            {isConnectionLost && (
              <span className="text-danger">
                <InlineMarkupText
                  text={t('chat_integration.connection_lost.detail')}
                />
              </span>
            )}
            {connectionStatusError != null && !isConnectionLost && (
              <span className="text-danger">
                {t('chat_integration.card.connection_status_load_failed')}
              </span>
            )}
            {/* SWR keeps the last good value after a failed refresh; it must not sit next to the failure sentence (9.12). */}
            {connectionStatus != null && connectionStatusError == null && (
              <span
                className={
                  connectionStatus.health === 'connected'
                    ? 'fw-bold text-success'
                    : 'fw-bold'
                }
                data-testid="grw-chat-integration-connection-health"
              >
                {describeConnectionHealth(connectionStatus.health)}
              </span>
            )}
          </div>

          <div className="mb-2">
            <div className="fw-bold">
              {t('chat_integration.card.capabilities')}
            </div>
            {capabilitiesError != null && (
              <p className="text-danger mb-0">
                {t('chat_integration.card.capabilities_load_failed')}
              </p>
            )}
            {capabilities != null && (
              <CapabilityReportTable report={capabilities} />
            )}
          </div>

          <button
            type="button"
            className="btn btn-link btn-sm text-secondary text-decoration-none d-inline-flex align-items-center align-self-start px-0"
            aria-expanded={isDetailsOpen}
            aria-controls={detailsId}
            onClick={toggleDetails}
          >
            {t('chat_integration.card.settings_toggle')}
            <span
              className="material-symbols-outlined fs-5 ms-1"
              aria-hidden="true"
            >
              {isDetailsOpen ? 'expand_less' : 'expand_more'}
            </span>
          </button>
          <Collapse isOpen={isDetailsOpen} id={detailsId}>
            {hasOpenedDetails && (
              <ConnectionDetails
                relationId={relation.relationId}
                onDisconnectRequested={openDisconnect}
              />
            )}
          </Collapse>

          <DisconnectModal
            isOpen={isDisconnectOpen}
            relationId={relation.relationId}
            name={name}
            onClose={closeDisconnect}
            onDisconnected={onDisconnected}
          />
        </>
      )}
    </div>
  );
};
