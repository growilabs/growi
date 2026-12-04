import type { JSX } from 'react';
import { useTranslation } from 'next-i18next';
import useSWR from 'swr';
import useSWRImmutable from 'swr/immutable';

import { fetchChannelList, fetchSettingsFor } from '../api';
import type { AdminChannelListView, RelationSettingsView } from '../types';
import { ChannelPermissionsForm } from './ChannelPermissionsForm';
import { useDescribeChannelListUnavailable } from './use-describe-channel-list-unavailable';

// Not a ProxyCallFailure kind, so it is described with the generic sentence.
const REQUEST_FAILED: AdminChannelListView = {
  channels: [],
  unavailable: 'request-failed',
};

export interface ChannelPermissionsSectionProps {
  readonly relationId: string;
}

export const ChannelPermissionsSection = ({
  relationId,
}: ChannelPermissionsSectionProps): JSX.Element => {
  const { t } = useTranslation('admin');
  const describeUnavailable = useDescribeChannelListUnavailable();

  const {
    data: settings,
    error: settingsError,
    mutate: mutateSettings,
  } = useSWR<RelationSettingsView>(
    `chat-integration-admin-settings-${relationId}`,
    fetchSettingsFor(relationId),
  );
  // Fetched once: a list that changed mid-edit would flip the "not in list" marks.
  const { data: channels, error: channelsError } =
    useSWRImmutable<AdminChannelListView>(
      `chat-integration-admin-channels-${relationId}`,
      fetchChannelList(relationId),
      { shouldRetryOnError: false },
    );

  const channelList =
    channels ?? (channelsError != null ? REQUEST_FAILED : undefined);

  return (
    <div className="mt-3">
      <h4 className="fs-6 fw-bold">
        {t('chat_integration.permissions.title')}
      </h4>
      {channelList?.unavailable != null && (
        <div className="alert alert-warning" role="alert">
          <div className="fw-bold">
            {t('chat_integration.permissions.list_unavailable.title')}
          </div>
          <div>{describeUnavailable(channelList.unavailable)}</div>
        </div>
      )}
      {settingsError != null && (
        <p className="text-danger mb-0">
          {t('chat_integration.permissions.load_failed')}
        </p>
      )}
      {settings != null && channelList != null && (
        // Keyed on the version: a save bumps it, rebuilding the form from what was saved.
        <ChannelPermissionsForm
          key={settings.version}
          relationId={relationId}
          savedPermissions={settings.settings.channelPermissions}
          channelList={channelList}
          onSaved={mutateSettings}
        />
      )}
    </div>
  );
};
