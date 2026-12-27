import type { IUserHasId } from '@growi/core';
import { Origin } from '@growi/core';
import type { HydratedDocument } from 'mongoose';

import type { Gen2Destination } from '~/features/chat-integration/server/notification';
import { subscribeRuleNames } from '~/interfaces/in-app-notification';
import type Crowi from '~/server/crowi';
import { GlobalNotificationSettingEvent } from '~/server/models/GlobalNotificationSetting';
import type { PageDocument } from '~/server/models/page';
import { getYjsService } from '~/server/service/yjs';
import loggerFactory from '~/utils/logger';

import { firePageGlobalNotification } from './page-notifications';

const logger = loggerFactory('growi:service:page-save:human-save-effects');

type UserNotificationOptions = {
  readonly isSlackEnabled?: boolean;
  readonly slackChannels?: string;
  readonly chatIntegrationDestinations?: Gen2Destination[];
};

export type HumanUpdateEffectArgs = UserNotificationOptions & {
  readonly pageId: string;
  readonly page: HydratedDocument<PageDocument>;
  readonly user: IUserHasId;
  readonly origin: Origin | undefined;
  readonly previousRevision: { readonly body: string } | null;
};

export type HumanCreateEffectArgs = UserNotificationOptions & {
  readonly page: HydratedDocument<PageDocument>;
  readonly user: IUserHasId;
};

type UserNotificationArgs = UserNotificationOptions & {
  readonly page: HydratedDocument<PageDocument>;
  readonly user: IUserHasId;
  readonly mode: 'create' | 'update';
  readonly previousRevision?: { readonly body: string } | null;
};

const fireUserNotification = async (
  crowi: Crowi,
  {
    page,
    user,
    mode,
    previousRevision,
    isSlackEnabled = false,
    slackChannels,
    chatIntegrationDestinations = [],
  }: UserNotificationArgs,
): Promise<void> => {
  // Gen 2 must be reachable even when Gen 1's isSlackEnabled is off
  // (Requirement 12.1, 12.2, 12.3).
  if (!isSlackEnabled && chatIntegrationDestinations.length === 0) {
    return;
  }

  try {
    const results = await crowi.userNotificationService.fire(
      page,
      user,
      slackChannels,
      mode,
      previousRevision != null ? { previousRevision } : undefined,
      {},
      chatIntegrationDestinations,
      isSlackEnabled,
    );
    for (const result of results) {
      if (result.status === 'rejected') {
        logger.error({ err: result.reason }, 'Create user notification failed');
      }
    }
  } catch (err) {
    logger.error({ err }, 'Create user notification failed');
  }
};

export const runAfterHumanUpdate = async (
  crowi: Crowi,
  args: HumanUpdateEffectArgs,
): Promise<void> => {
  const { pageId, page, user, origin, previousRevision } = args;

  // Reflect the updates in ydoc
  if (origin === Origin.View || origin === undefined) {
    const yjsService = getYjsService();
    await yjsService.syncWithTheLatestRevisionForce(pageId);
  }

  await firePageGlobalNotification(
    crowi,
    GlobalNotificationSettingEvent.PAGE_EDIT,
    page,
    user,
  );

  await fireUserNotification(crowi, { ...args, mode: 'update' });
};

export const runAfterHumanCreate = async (
  crowi: Crowi,
  args: HumanCreateEffectArgs,
): Promise<void> => {
  const { page, user } = args;

  await firePageGlobalNotification(
    crowi,
    GlobalNotificationSettingEvent.PAGE_CREATE,
    page,
    user,
  );

  await fireUserNotification(crowi, { ...args, mode: 'create' });

  try {
    await crowi.inAppNotificationService.createSubscription(
      user._id,
      page._id,
      subscribeRuleNames.PAGE_CREATE,
    );
  } catch (err) {
    logger.error({ err }, 'Failed to create subscription document');
  }
};
