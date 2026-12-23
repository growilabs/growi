import { SubscriptionStatusType } from '@growi/core';
import mongoose from 'mongoose';

import ExternalUserGroupRelation from '~/features/external-user-group/server/models/external-user-group-relation';
import { SupportedTargetModel } from '~/interfaces/activity';
import getPageModel from '~/server/models/page';
import Subscription from '~/server/models/subscription';
import UserGroupRelation from '~/server/models/user-group-relation';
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
    { $group: { _id: '$user', pageIds: { $addToSet: '$target' } } },
  ])
    .allowDiskUse(true)
    .cursor();

  let deletedCount = 0;
  for await (const { _id: userId, pageIds } of cursor) {
    // Grant-only check, deliberately not through addViewerCondition: it must not
    // read configs (not loaded under the migrate-mongo CLI) and must not hide user
    // pages. Empty and link-only pages count as viewable, and a page that is not
    // stored is not returned.
    const user = { _id: userId };
    const userGroups = [
      ...(await UserGroupRelation.findAllUserGroupIdsRelatedToUser(user)),
      ...(await ExternalUserGroupRelation.findAllUserGroupIdsRelatedToUser(
        user,
      )),
    ];
    const viewablePages = await new Page.PageQueryBuilder(
      Page.find({ _id: { $in: pageIds } }),
      true,
    )
      .addConditionToFilteringByViewer(user, userGroups, true)
      .query.exec();
    const viewablePageIds = new Set(
      viewablePages.map((page) => String(page._id)),
    );
    const unviewablePageIds = pageIds.filter(
      (pageId) => !viewablePageIds.has(String(pageId)),
    );
    if (unviewablePageIds.length === 0) {
      continue;
    }
    const result = await Subscription.deleteMany({
      ...subscribedPages,
      ...subscribing,
      user: userId,
      target: { $in: unviewablePageIds },
    });
    deletedCount += result.deletedCount;
  }

  logger.info({ deletedCount }, 'Migration has successfully applied');
}

export async function down() {
  // Irreversible: the deleted subscriptions are not recorded.
}
