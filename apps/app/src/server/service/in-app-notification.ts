import type {
  HasObjectId,
  IPage,
  IPageHasId,
  IUser,
  IUserHasId,
} from '@growi/core';
import { SubscriptionStatusType } from '@growi/core';
import { toLegacyAttachmentShape } from '@growi/core/dist/models/serializers';
import { subDays } from 'date-fns/subDays';
import type { FilterQuery, Types, UpdateQuery } from 'mongoose';
import mongoose from 'mongoose';

import type {
  auditlogbulkexportjobs,
  pagebulkexportjobs,
} from '~/generated/prisma/client';
import {
  AllEssentialActions,
  SupportedAction,
  SupportedTargetModel,
} from '~/interfaces/activity';
import type {
  IInAppNotification,
  PaginateResult,
} from '~/interfaces/in-app-notification';
import { InAppNotificationStatuses } from '~/interfaces/in-app-notification';
import type { ActivityDocument } from '~/server/models/activity';
import type { InAppNotificationDocument } from '~/server/models/in-app-notification';
import { InAppNotification } from '~/server/models/in-app-notification';
import InAppNotificationSettings from '~/server/models/in-app-notification-settings';
import type { PageModel } from '~/server/models/page';
import Subscription from '~/server/models/subscription';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import type Crowi from '../crowi';
import { filterUsersWhoCanViewPage } from './in-app-notification/filter-page-viewers';
import {
  generateSnapshot,
  isIPage,
} from './in-app-notification/in-app-notification-utils';
import { type PreNotify, preNotifyService } from './pre-notify';
import { getRoomNameWithId, RoomPrefix } from './socket-io/helper';

const { STATUS_UNOPENED, STATUS_OPENED } = InAppNotificationStatuses;

const logger = loggerFactory('growi:service:inAppNotification');

const hasAttachmentRef = (
  target: unknown,
): target is { attachment: NonNullable<unknown> } =>
  target != null &&
  typeof target === 'object' &&
  'attachment' in target &&
  target.attachment != null;

export class InAppNotificationService {
  crowi!: Crowi;

  socketIoService!: any;

  activityEvent!: any;

  constructor(crowi: Crowi) {
    this.crowi = crowi;
    this.activityEvent = crowi.events.activity;
    this.socketIoService = crowi.socketIoService;

    this.emitSocketIo = this.emitSocketIo.bind(this);
    this.upsertByActivity = this.upsertByActivity.bind(this);
    this.getUnreadCountByUser = this.getUnreadCountByUser.bind(this);
    this.createInAppNotification = this.createInAppNotification.bind(this);

    this.initActivityEventListeners();
  }

  initActivityEventListeners(): void {
    this.activityEvent.on(
      'updated',
      async (
        activity: ActivityDocument,
        target: IUser | IPage | pagebulkexportjobs | auditlogbulkexportjobs,
        preNotify: PreNotify,
        snapshot?: string,
      ) => {
        try {
          const shouldNotification =
            activity != null &&
            target != null &&
            (AllEssentialActions as ReadonlyArray<string>).includes(
              activity.action,
            );
          if (shouldNotification) {
            await this.createInAppNotification(
              activity,
              target,
              preNotify,
              snapshot,
            );
          }
        } catch (err) {
          logger.error('Create InAppNotification failed', err);
        }
      },
    );
  }

  emitSocketIo = async (targetUsers) => {
    if (this.socketIoService.isInitialized) {
      targetUsers.forEach(async (userId) => {
        // emit to the room for each user
        await this.socketIoService
          .getDefaultSocket()
          .in(getRoomNameWithId(RoomPrefix.USER, userId))
          .emit('notificationUpdated');
      });
    }
  };

  upsertByActivity = async (
    users: Types.ObjectId[],
    activity: ActivityDocument,
    snapshot: string,
    createdAt?: Date | null,
  ): Promise<void> => {
    const { _id: activityId, targetModel, target, action } = activity;
    const now = createdAt || Date.now();
    const lastWeek = subDays(now, 7);
    const operations = users.map((user) => {
      const filter: FilterQuery<InAppNotificationDocument> = {
        user,
        target,
        action,
        createdAt: { $gt: lastWeek },
        snapshot,
      };
      const parameters: UpdateQuery<InAppNotificationDocument> = {
        user,
        targetModel,
        target,
        action,
        status: STATUS_UNOPENED,
        createdAt: now,
        snapshot,
        $addToSet: { activities: activityId },
      };
      return {
        updateOne: {
          filter,
          update: parameters,
          upsert: true,
        },
      };
    });

    await InAppNotification.bulkWrite(operations);
    logger.info('InAppNotification bulkWrite has run');
    return;
  };

  private findViewablePageTargetIds = async (
    user: IUserHasId,
    notifications: readonly InAppNotificationDocument[],
  ): Promise<ReadonlySet<string>> => {
    const pageIds = notifications
      .filter(
        (n) =>
          n.targetModel === SupportedTargetModel.MODEL_PAGE && n.target != null,
      )
      .map((n) => n.target);
    if (pageIds.length === 0) {
      return new Set();
    }
    const Page = mongoose.model<IPage, PageModel>('Page');
    const viewablePages = await Page.findByIdsAndViewer(
      pageIds,
      user,
      null,
      true,
      true,
    );
    return new Set(viewablePages.map((page) => page._id.toString()));
  };

  getLatestNotificationsByUser = async (
    user: IUserHasId,
    queryOptions: {
      offset: number;
      limit: number;
      status?: InAppNotificationStatuses;
    },
  ): Promise<PaginateResult<InAppNotificationDocument>> => {
    const { limit, offset, status } = queryOptions;

    try {
      const paginateOptions = { user: user._id };
      if (status != null) {
        Object.assign(paginateOptions, { status });
      }
      // TODO: import @types/mongoose-paginate-v2 and use PaginateResult as a type after upgrading mongoose v6.0.0
      const paginationResult = await (InAppNotification as any).paginate(
        paginateOptions,
        {
          sort: { createdAt: -1 },
          limit,
          offset,
          populate: [
            { path: 'user' },
            { path: 'activities', populate: { path: 'user' } },
          ],
        },
      );
      // target.attachment is populated via prisma by
      // populateTargetAttachments after toObject(): mongoose casts a
      // prisma row assigned to a ref path back to an ObjectId, dropping
      // `downloadPathProxied`.
      // A change proposal is never loaded: it holds every operation (paths and
      // bodies), while a recipient may only see its own snapshot. A page the
      // user cannot view now is not loaded either: the loaded page is its
      // current state (path, grant), not the one the notification was about.
      // A page notification may have a null target: emptying the trash
      // records its activity without one.
      const docs: InAppNotificationDocument[] = paginationResult.docs;
      const viewablePageIds = await this.findViewablePageTargetIds(user, docs);
      await InAppNotification.populate(
        docs.filter((doc) =>
          doc.targetModel === SupportedTargetModel.MODEL_PAGE
            ? doc.target != null && viewablePageIds.has(doc.target.toString())
            : doc.targetModel !== SupportedTargetModel.MODEL_CHANGE_PROPOSAL,
        ),
        { path: 'target' },
      );

      return paginationResult;
    } catch (err) {
      logger.error('Error', err);
      throw new Error(err);
    }
  };

  // TODO: populate target.attachment in the notification query itself once
  // InAppNotification is migrated to prisma. Read through prisma so it carries
  // the computed `downloadPathProxied`.
  populateTargetAttachments = async <T extends IInAppNotification>(
    notifications: T[],
  ): Promise<T[]> => {
    const attachmentIds = [
      ...new Set<string>(
        notifications
          .map(({ target }) => target)
          .filter(hasAttachmentRef)
          .map(({ attachment }) => String(attachment)),
      ),
    ];
    if (attachmentIds.length === 0) {
      return notifications;
    }

    const attachments = await prisma.attachments.findMany({
      where: { id: { in: attachmentIds } },
    });
    const attachmentsById = new Map(
      attachments.map((attachment) => [attachment.id, attachment]),
    );

    return notifications.map((notification) => {
      const { target } = notification;
      if (!hasAttachmentRef(target)) {
        return notification;
      }
      const attachment = attachmentsById.get(String(target.attachment));
      return {
        ...notification,
        target: {
          ...target,
          attachment: attachment ? toLegacyAttachmentShape(attachment) : null,
        },
      };
    });
  };

  hideChangeProposalTargets = <T extends IInAppNotification>(
    notifications: T[],
  ): T[] =>
    notifications.map((notification) =>
      notification.targetModel === SupportedTargetModel.MODEL_CHANGE_PROPOSAL
        ? { ...notification, target: { _id: notification.target } }
        : notification,
    );

  open = async (
    user: IUser & HasObjectId,
    id: Types.ObjectId,
  ): Promise<void> => {
    const query = { _id: id, user: user._id };
    const parameters = { status: STATUS_OPENED };
    const options = { new: true };

    await InAppNotification.findOneAndUpdate(query, parameters, options);
    return;
  };

  updateAllNotificationsAsOpened = async (
    user: IUser & HasObjectId,
  ): Promise<void> => {
    const filter = { user: user._id, status: STATUS_UNOPENED };
    const options = { status: STATUS_OPENED };

    await InAppNotification.updateMany(filter, options);
    return;
  };

  getUnreadCountByUser = async (
    user: Types.ObjectId,
  ): Promise<number | undefined> => {
    const query = { user, status: STATUS_UNOPENED };

    try {
      const count = await InAppNotification.countDocuments(query);

      return count;
    } catch (err) {
      logger.error('Error on getUnreadCountByUser', err);
      throw err;
    }
  };

  // Mention notifications are generated directly without a dedicated Activity document.
  // Rationale:
  //   - A mention is a sub-event of ACTION_COMMENT_CREATE; creating a separate Activity
  //     would split one comment post into two activities.
  //   - Going through the upsertByActivity flow would apply the 7-day dedup window,
  //     which is not desired for mentions (every mention must notify).
  // Note: notification.action (COMMENT_MENTION) intentionally differs from the
  // referenced activity.action (COMMENT_CREATE). See PR #11022 for discussion
  insertMentionNotifications = async (
    mentionedUserIds: Types.ObjectId[],
    actionUserId: Types.ObjectId,
    activityId: Types.ObjectId,
    page: IPageHasId,
  ): Promise<void> => {
    const filteredUserIds = mentionedUserIds.filter(
      (userId) => userId.toString() !== actionUserId.toString(),
    );

    if (filteredUserIds.length === 0) {
      return;
    }

    const now = new Date();
    const snapshot = await generateSnapshot(
      SupportedTargetModel.MODEL_PAGE,
      page,
    );

    const documents = filteredUserIds.map((userId) => ({
      user: userId,
      targetModel: SupportedTargetModel.MODEL_PAGE,
      target: page._id,
      action: SupportedAction.ACTION_COMMENT_MENTION,
      status: STATUS_UNOPENED,
      createdAt: now,
      snapshot,
      activities: [activityId],
    }));

    await InAppNotification.insertMany(documents, { ordered: false });
    logger.info(
      `insertMentionNotifications: inserted ${filteredUserIds.length} notifications`,
    );
    await this.emitSocketIo(filteredUserIds);
  };

  createSubscription = async (
    userId: Types.ObjectId,
    pageId: Types.ObjectId,
    targetRuleName: string,
  ): Promise<void> => {
    const query = { userId };
    const inAppNotificationSettings =
      await InAppNotificationSettings.findOne(query);
    if (inAppNotificationSettings != null) {
      const subscribeRule = inAppNotificationSettings.subscribeRules.find(
        (subscribeRule) => subscribeRule.name === targetRuleName,
      );
      if (subscribeRule != null && subscribeRule.isEnabled) {
        await Subscription.subscribeByPageId(
          userId,
          pageId,
          SubscriptionStatusType.SUBSCRIBE,
        );
      }
    }

    return;
  };

  createInAppNotification = async function (
    activity: ActivityDocument,
    target: IUser | IPage | pagebulkexportjobs | auditlogbulkexportjobs,
    preNotify: PreNotify,
    prebuiltSnapshot?: string,
  ): Promise<void> {
    const shouldNotification =
      activity != null &&
      target != null &&
      (AllEssentialActions as ReadonlyArray<string>).includes(activity.action);

    const targetModel = activity.targetModel;

    const snapshot =
      prebuiltSnapshot ?? (await generateSnapshot(targetModel, target));

    if (shouldNotification) {
      const props = preNotifyService.generateInitialPreNotifyProps();

      await preNotify(props);

      const recipients = isIPage(targetModel, target)
        ? await filterUsersWhoCanViewPage(
            activity.target,
            target,
            props.notificationTargetUsers ?? [],
          )
        : props.notificationTargetUsers;

      await this.upsertByActivity(recipients, activity, snapshot);
      await this.emitSocketIo(recipients);
    } else {
      throw Error('no activity to notify');
    }
    return;
  };
}
