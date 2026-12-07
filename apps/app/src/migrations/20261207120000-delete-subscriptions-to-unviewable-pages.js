import { SubscriptionStatusType } from '@growi/core';
import mongoose from 'mongoose';

import ExternalUserGroupRelation from '~/features/external-user-group/server/models/external-user-group-relation';
import { SupportedTargetModel } from '~/interfaces/activity';
import getPageModel from '~/server/models/page';
import Subscription from '~/server/models/subscription';
import UserGroupRelation from '~/server/models/user-group-relation';
import { canViewPageByGrant } from '~/server/util/can-view-page-by-grant';
import { divideByType } from '~/server/util/granted-group';
import {
  getModelSafely,
  getMongoUri,
  mongoOptions,
} from '~/server/util/mongoose-utils';
import loggerFactory from '~/utils/logger';

const logger = loggerFactory(
  'growi:migrate:delete-subscriptions-to-unviewable-pages',
);

// Under the migrate-mongo CLI nothing has opened a mongoose connection yet; a
// caller that already holds one (the integration test) must not be re-connected.
async function connectIfDisconnected() {
  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(getMongoUri(), mongoOptions);
  }
}

// Each user's memberships among the granted groups only.
async function findGrantedGroupIdsByUser(grantedGroups, userIds) {
  const { grantedUserGroups, grantedExternalUserGroups } =
    divideByType(grantedGroups);
  const query = (groupIds) => ({
    relatedGroup: { $in: groupIds },
    relatedUser: { $in: userIds },
  });
  const projection = { relatedUser: 1, relatedGroup: 1 };
  const [relations, externalRelations] = await Promise.all([
    grantedUserGroups.length === 0
      ? []
      : UserGroupRelation.find(query(grantedUserGroups), projection).lean(),
    grantedExternalUserGroups.length === 0
      ? []
      : ExternalUserGroupRelation.find(
          query(grantedExternalUserGroups),
          projection,
        ).lean(),
  ]);
  const byUser = Map.groupBy([...relations, ...externalRelations], (relation) =>
    String(relation.relatedUser),
  );
  return new Map(
    [...byUser].map(([userId, userRelations]) => [
      userId,
      userRelations.map((relation) => String(relation.relatedGroup)),
    ]),
  );
}

// Nobody can view a page that is not stored (deleted completely).
async function filterUsersWhoCanViewPage(Page, pageId, userIds) {
  const page = await Page.findById(pageId, {
    grant: 1,
    grantedUsers: 1,
    grantedGroups: 1,
  }).lean();
  if (page == null) {
    return [];
  }
  const grantedGroups = page.grantedGroups ?? [];
  const groupIdsByUser = await findGrantedGroupIdsByUser(
    grantedGroups,
    userIds,
  );
  const grantIds = {
    grant: page.grant,
    grantedUserIds: (page.grantedUsers ?? []).map(String),
    grantedGroupIds: grantedGroups.map((group) => String(group.item)),
  };
  // Link-only pages count, as in the subscribe API's check.
  return userIds.filter((userId) =>
    canViewPageByGrant(
      grantIds,
      {
        userId: String(userId),
        userGroupIds: groupIdsByUser.get(String(userId)) ?? [],
      },
      { includeAnyoneWithTheLink: true },
    ),
  );
}

/**
 * Delete the subscriptions to a page that their subscriber cannot view, or
 * that no longer exists.
 *
 * WHY: PUT /page/subscribe used to accept any page id, so a user could
 * subscribe to a page they cannot view and then receive its path and the
 * acting users in notifications. The API now refuses that, but subscriptions
 * made before stay and keep being notified.
 *
 * A subscriber who could view the page when subscribing and lost access since
 * is indistinguishable from the above, so that subscription is deleted too;
 * they can subscribe again once they regain access. UNSUBSCRIBE rows are kept:
 * they deliver nothing. Idempotent.
 */
export async function up() {
  logger.info('Apply migration: delete subscriptions to unviewable pages');
  await connectIfDisconnected();
  const Page = getModelSafely('Page') || getPageModel();

  const subscribedPages = { targetModel: SupportedTargetModel.MODEL_PAGE };
  const subscribing = { status: SubscriptionStatusType.SUBSCRIBE };

  // $group is a blocking stage: every group is built before the first delete below.
  const cursor = Subscription.aggregate([
    { $match: { ...subscribedPages, ...subscribing } },
    { $group: { _id: '$target', users: { $addToSet: '$user' } } },
  ])
    .allowDiskUse(true)
    .cursor();

  let deletedCount = 0;
  for await (const { _id: pageId, users } of cursor) {
    const viewers = await filterUsersWhoCanViewPage(Page, pageId, users);
    const viewerIds = new Set(viewers.map(String));
    const nonViewers = users.filter((user) => !viewerIds.has(String(user)));
    if (nonViewers.length === 0) {
      continue;
    }
    const result = await Subscription.deleteMany({
      ...subscribedPages,
      ...subscribing,
      target: pageId,
      user: { $in: nonViewers },
    });
    deletedCount += result.deletedCount;
  }

  logger.info('Migration has successfully applied', { deletedCount });
}

export async function down() {
  // Irreversible: the deleted subscriptions are not recorded.
}
