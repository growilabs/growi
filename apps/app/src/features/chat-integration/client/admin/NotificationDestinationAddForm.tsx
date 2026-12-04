import { type JSX, useCallback, useId, useState } from 'react';
import { useTranslation } from 'next-i18next';

import { TriggerEventType } from '~/client/interfaces/global-notification';
import { apiv3Post } from '~/client/util/apiv3-client';
import { toastError, toastSuccess } from '~/client/util/toastr';

import { type PickerChannel, useDescribeChannel } from './channel-picker';
import { destinationsEndpointFor } from './notification-destinations-endpoint';

const DEFAULT_PATH_PATTERN = '/*';

// Each `t` call below takes a literal key so the i18n audit can see it.
const EVENT_OPTIONS = [
  {
    value: TriggerEventType.CREATE,
    labelKey: 'notification_settings.event_pageCreate',
  },
  {
    value: TriggerEventType.EDIT,
    labelKey: 'notification_settings.event_pageEdit',
  },
  {
    value: TriggerEventType.MOVE,
    labelKey: 'notification_settings.event_pageMove',
  },
  {
    value: TriggerEventType.DELETE,
    labelKey: 'notification_settings.event_pageDelete',
  },
  {
    value: TriggerEventType.LIKE,
    labelKey: 'notification_settings.event_pageLike',
  },
  {
    value: TriggerEventType.POST,
    labelKey: 'notification_settings.event_comment',
  },
] as const;

export interface NotificationDestinationAddFormProps {
  readonly relationId: string;
  readonly channels: readonly PickerChannel[];
  /** Called after a successful add so the caller can reload the list. */
  readonly onAdded: () => void;
}

export const NotificationDestinationAddForm = ({
  relationId,
  channels,
  onAdded,
}: NotificationDestinationAddFormProps): JSX.Element => {
  const { t } = useTranslation('admin');
  const describeChannel = useDescribeChannel();

  const [channelId, setChannelId] = useState('');
  const [pathPattern, setPathPattern] = useState(DEFAULT_PATH_PATTERN);
  const [triggerEvents, setTriggerEvents] = useState<readonly string[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  // Safe with `id=`/`htmlFor=`/`aria-describedby=` -- see apps/app/.claude/rules/ui-pitfalls.md.
  const baseId = useId();
  const channelSelectId = `${baseId}-channel`;
  const pathPatternId = `${baseId}-path`;
  const noEventsId = `${baseId}-no-events`;

  const hasNoEvents = triggerEvents.length === 0;

  const handleEventToggle = useCallback(
    (event: string) => () => {
      setTriggerEvents((prev) =>
        prev.includes(event)
          ? prev.filter((each) => each !== event)
          : [...prev, event],
      );
    },
    [],
  );

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setIsSaving(true);
      try {
        // Only the identifier is sent: the server resolves the name itself.
        await apiv3Post(destinationsEndpointFor(relationId), {
          channelId,
          pathPattern,
          triggerEvents: [...triggerEvents],
        });
        toastSuccess(t('chat_integration.notification_destinations.saved'));
        setChannelId('');
        setPathPattern(DEFAULT_PATH_PATTERN);
        setTriggerEvents([]);
        onAdded();
      } catch {
        toastError(t('chat_integration.notification_destinations.save_failed'));
      } finally {
        setIsSaving(false);
      }
    },
    [channelId, onAdded, pathPattern, relationId, t, triggerEvents],
  );

  return (
    <form
      onSubmit={handleSubmit}
      data-testid="grw-chat-integration-destination-form"
    >
      <div className="row align-items-end g-2">
        <div className="col-5">
          <label className="form-label mb-0" htmlFor={channelSelectId}>
            {t('chat_integration.notification_destinations.form.channel')}
          </label>
          <select
            id={channelSelectId}
            className="form-select"
            value={channelId}
            onChange={(e) => setChannelId(e.target.value)}
            required
          >
            <option value="">
              {t(
                'chat_integration.notification_destinations.form.select_channel',
              )}
            </option>
            {channels.map((channel) => (
              <option key={channel.channelId} value={channel.channelId}>
                {describeChannel(channel)}
              </option>
            ))}
          </select>
        </div>
        <div className="col-4">
          <label className="form-label mb-0" htmlFor={pathPatternId}>
            {t('chat_integration.notification_destinations.form.path')}
          </label>
          <input
            id={pathPatternId}
            type="text"
            className="form-control"
            value={pathPattern}
            onChange={(e) => setPathPattern(e.target.value)}
            required
          />
        </div>
        <div className="col-3">
          <button
            type="submit"
            className="btn btn-primary"
            disabled={isSaving || channelId === '' || hasNoEvents}
            aria-describedby={hasNoEvents ? noEventsId : undefined}
          >
            {isSaving
              ? t('chat_integration.notification_destinations.form.adding')
              : t('chat_integration.notification_destinations.add')}
          </button>
        </div>
      </div>
      <div className="mt-2">
        {EVENT_OPTIONS.map((event) => (
          <div className="form-check form-check-inline" key={event.value}>
            <input
              className="form-check-input"
              type="checkbox"
              id={`${baseId}-${event.value}`}
              checked={triggerEvents.includes(event.value)}
              onChange={handleEventToggle(event.value)}
            />
            <label
              className="form-check-label"
              htmlFor={`${baseId}-${event.value}`}
            >
              {t(event.labelKey)}
            </label>
          </div>
        ))}
      </div>
      {hasNoEvents && (
        <p id={noEventsId} className="form-text text-danger mb-0">
          {t('chat_integration.notification_destinations.form.no_events')}
        </p>
      )}
    </form>
  );
};
