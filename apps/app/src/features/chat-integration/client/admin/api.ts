import type {
  CapabilityReport,
  ConnectionStatusView,
  RelationSettings,
} from '@growi/chat';

import { apiv3Delete, apiv3Get, apiv3Post } from '~/client/util/apiv3-client';

import type {
  AdminChannelListView,
  AdminRelationListItem,
  EncryptionStatus,
  NotificationDestinationIdentifier,
  RelationSettingsView,
  SaveSettingsOutcome,
} from './types';

export const fetchEncryptionStatus = async (): Promise<EncryptionStatus> => {
  const res = await apiv3Get<EncryptionStatus>(
    '/chat-integration/admin/encryption-status',
  );
  return res.data;
};

export const fetchRelations = async (): Promise<AdminRelationListItem[]> => {
  const res = await apiv3Get<{ relations: AdminRelationListItem[] }>(
    '/chat-integration/admin/relations',
  );
  return res.data.relations;
};

export const fetchCapabilitiesFor = (
  relationId: string,
): (() => Promise<CapabilityReport>) => {
  return async () => {
    const res = await apiv3Get<CapabilityReport>(
      `/chat-integration/admin/relations/${relationId}/capabilities`,
    );
    return res.data;
  };
};

export const fetchConnectionStatusFor = (
  relationId: string,
): (() => Promise<ConnectionStatusView>) => {
  return async () => {
    const res = await apiv3Get<ConnectionStatusView>(
      `/chat-integration/admin/relations/${relationId}/connection-status`,
    );
    return res.data;
  };
};

export const fetchSettingsFor = (
  relationId: string,
): (() => Promise<RelationSettingsView>) => {
  return async () => {
    const res = await apiv3Get<RelationSettingsView>(
      `/chat-integration/admin/relations/${relationId}/settings`,
    );
    return res.data;
  };
};

export const saveSettingsFor = async (
  relationId: string,
  channelPermissions: RelationSettings['channelPermissions'],
): Promise<SaveSettingsOutcome> => {
  const res = await apiv3Post<SaveSettingsOutcome>(
    `/chat-integration/admin/relations/${relationId}/settings`,
    { channelPermissions },
  );
  return res.data;
};

export const fetchChannelList = (
  relationId: string,
): (() => Promise<AdminChannelListView>) => {
  return async () => {
    const res = await apiv3Get<AdminChannelListView>(
      `/chat-integration/admin/relations/${relationId}/channels`,
    );
    return res.data;
  };
};

// The identifier travels as query params: a path pattern contains `/`.
export const deleteNotificationDestination = async (
  relationId: string,
  destination: NotificationDestinationIdentifier,
): Promise<void> => {
  await apiv3Delete(
    `/chat-integration/admin/relations/${relationId}/notification-destinations`,
    { channelId: destination.channelId, pathPattern: destination.pathPattern },
  );
};

export const unpairRelationFor = async (relationId: string): Promise<void> => {
  await apiv3Post(`/chat-integration/admin/relations/${relationId}/unpair`, {});
};
