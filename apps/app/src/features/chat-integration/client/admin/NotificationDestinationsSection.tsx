// Which channels a relation posts page notifications to (Requirement 2.2),
// and the warning about a channel that the existing Slack notification also
// posts to (Requirement 12.4).
//
// The channel is PICKED FROM A LIST, never typed. The list and the warnings
// come from ONE endpoint, because the server refreshes the stored channel
// names from the very fetch that answers this call (see
// `server/admin/notification-destinations.ts`).

import { type JSX, useCallback, useId, useState } from 'react';
import { isErrorV3 } from '@growi/core/dist/models';
import { useTranslation } from 'next-i18next';
import { Collapse } from 'reactstrap';
import useSWR from 'swr';

import { apiv3Get } from '~/client/util/apiv3-client';
import { toastError, toastSuccess } from '~/client/util/toastr';

import { deleteNotificationDestination } from './api';
import type { PickerChannel } from './channel-picker';
import { NotificationDestinationAddForm } from './NotificationDestinationAddForm';
import { destinationsEndpointFor } from './notification-destinations-endpoint';
import { useDescribeChannelListUnavailable } from './permissions/use-describe-channel-list-unavailable';
import type { NotificationDestinationIdentifier } from './types';

interface AdminNotificationDestination {
  readonly platform: string;
  readonly channelId: string;
  readonly channelName: string;
  readonly pathPattern: string;
  readonly triggerEvents: readonly string[];
}

interface NotificationDestinationsView {
  readonly destinations: readonly AdminNotificationDestination[];
  readonly channels: readonly (PickerChannel & { readonly platform: string })[];
  readonly channelsUnavailable: string | null;
  readonly overlaps: ReadonlyArray<{
    readonly channelId: string;
    readonly channelName: string;
  }>;
  readonly overlapsMayBeStale: boolean;
}

// The server answers 404 with this code when the row is already gone.
const DESTINATION_NOT_FOUND = 'destination-not-found';

const isNotFound = (errors: unknown): boolean => {
  const first: unknown = Array.isArray(errors) ? errors[0] : undefined;
  return isErrorV3(first) && first.code === DESTINATION_NOT_FOUND;
};

const fetchDestinationsFor = (
  relationId: string,
): (() => Promise<NotificationDestinationsView>) => {
  return async () => {
    const res = await apiv3Get<NotificationDestinationsView>(
      destinationsEndpointFor(relationId),
    );
    return res.data;
  };
};

export const NotificationDestinationsSection = ({
  relationId,
}: {
  relationId: string;
}): JSX.Element => {
  const { t } = useTranslation('admin');
  const describeUnavailable = useDescribeChannelListUnavailable();
  const { data, error, mutate } = useSWR<NotificationDestinationsView>(
    `chat-integration-admin-destinations-${relationId}`,
    fetchDestinationsFor(relationId),
  );

  const addFormId = useId();
  const [isAddOpen, setIsAddOpen] = useState(false);
  const toggleAdd = useCallback(() => setIsAddOpen((open) => !open), []);

  const handleAdded = useCallback(() => {
    setIsAddOpen(false);
    mutate();
  }, [mutate]);

  const handleDelete = useCallback(
    async (destination: NotificationDestinationIdentifier) => {
      try {
        await deleteNotificationDestination(relationId, {
          channelId: destination.channelId,
          pathPattern: destination.pathPattern,
        });
      } catch (err) {
        if (!isNotFound(err)) {
          toastError(
            t('chat_integration.notification_destinations.delete_failed'),
          );
          return;
        }
      }
      // An already-gone row ends in the same state the administrator asked for.
      toastSuccess(t('chat_integration.notification_destinations.deleted'));
      await mutate();
    },
    [mutate, relationId, t],
  );

  return (
    <div className="mt-3 pt-3 border-top">
      <span className="fw-bold">
        {t('chat_integration.notification_destinations.title')}
      </span>

      {error != null && (
        <p className="text-danger mb-0">
          {t('chat_integration.notification_destinations.load_failed')}
        </p>
      )}

      {data != null && data.overlaps.length > 0 && (
        <div
          className="alert alert-warning mt-2 mb-2"
          role="alert"
          data-testid="grw-chat-integration-destination-overlap-warning"
        >
          {t('chat_integration.notification_destinations.overlap_warning', {
            channels: data.overlaps
              .map((overlap) => overlap.channelName)
              .join(', '),
          })}
        </div>
      )}

      {/* Next to the overlap warning on purpose: an empty warning area would
          otherwise read as "checked, nothing overlaps". */}
      {data?.overlapsMayBeStale === true && (
        <div
          className="alert alert-warning mt-2 mb-2"
          role="alert"
          data-testid="grw-chat-integration-destination-overlap-stale"
        >
          {t('chat_integration.notification_destinations.overlap_stale')}
        </div>
      )}

      {data != null && data.destinations.length === 0 && (
        <p className="text-muted mb-2">
          {t('chat_integration.notification_destinations.none_yet')}
        </p>
      )}

      {data != null && data.destinations.length > 0 && (
        <ul className="list-unstyled mb-2">
          {data.destinations.map((destination) => (
            <li
              key={`${destination.channelId}-${destination.pathPattern}`}
              className="border rounded bg-body-tertiary p-2 mt-2"
              data-testid="grw-chat-integration-destination-row"
            >
              <div className="d-flex justify-content-between align-items-start gap-2">
                <span className="fw-bold text-break">
                  {destination.channelName}
                </span>
                <button
                  type="button"
                  className="btn btn-link btn-sm text-danger flex-shrink-0 p-0"
                  aria-label={t(
                    'chat_integration.notification_destinations.delete',
                  )}
                  title={t('chat_integration.notification_destinations.delete')}
                  onClick={() => handleDelete(destination)}
                >
                  <span
                    className="material-symbols-outlined fs-5"
                    aria-hidden="true"
                  >
                    delete
                  </span>
                </button>
              </div>
              <dl className="small mb-0 mt-1">
                <dt className="text-muted fw-normal">
                  {t(
                    'chat_integration.notification_destinations.table.channel_id',
                  )}
                </dt>
                <dd className="mb-1 text-break">{destination.channelId}</dd>
                <dt className="text-muted fw-normal">
                  {t('chat_integration.notification_destinations.table.path')}
                </dt>
                <dd className="mb-1 text-break">{destination.pathPattern}</dd>
                <dt className="text-muted fw-normal">
                  {t('chat_integration.notification_destinations.table.events')}
                </dt>
                <dd className="mb-0 text-break">
                  {destination.triggerEvents.join(', ')}
                </dd>
              </dl>
            </li>
          ))}
        </ul>
      )}

      {data?.channelsUnavailable != null && (
        <p className="text-danger mb-0">
          {t(
            'chat_integration.notification_destinations.channels_unavailable',
            {
              reason: describeUnavailable(data.channelsUnavailable),
            },
          )}
        </p>
      )}

      {data != null && data.channelsUnavailable == null && (
        <>
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center"
            aria-expanded={isAddOpen}
            aria-controls={addFormId}
            onClick={toggleAdd}
          >
            <span
              className="material-symbols-outlined fs-5 me-1"
              aria-hidden="true"
            >
              add
            </span>
            {t('chat_integration.notification_destinations.add_toggle')}
          </button>
          <Collapse isOpen={isAddOpen} id={addFormId}>
            <div className="border rounded p-3 mt-2">
              <NotificationDestinationAddForm
                relationId={relationId}
                channels={data.channels}
                onAdded={handleAdded}
              />
            </div>
          </Collapse>
        </>
      )}
    </div>
  );
};

NotificationDestinationsSection.displayName = 'NotificationDestinationsSection';
