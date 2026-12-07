import { SubscriptionStatusType } from '@growi/core';
import mongoose from 'mongoose';

import { SupportedTargetModel } from '~/interfaces/activity';
import getPageModel from '~/server/models/page';
import Subscription from '~/server/models/subscription';
import { filterUsersWhoCanViewPage } from '~/server/service/in-app-notification/filter-page-viewers';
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
  // filterUsersWhoCanViewPage reads the registered Page model
  if (getModelSafely('Page') == null) {
    getPageModel();
  }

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
    const viewers = await filterUsersWhoCanViewPage(pageId, users);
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
