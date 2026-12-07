import {
  GroupType,
  type IUserHasId,
  PageGrant,
  SubscriptionStatusType,
} from '@growi/core';
import mongoose, { type HydratedDocument, Types } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import { SupportedTargetModel } from '~/interfaces/activity';
import type { PageDocument, PageModel } from '~/server/models/page';
import Subscription from '~/server/models/subscription';
import UserGroup from '~/server/models/user-group';
import UserGroupRelation from '~/server/models/user-group-relation';

import { up } from './20261207120000-delete-subscriptions-to-unviewable-pages';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const PREFIX = `/delete-subscriptions-to-unviewable-pages-integ-${WORKER_ID}`;

describe('delete-subscriptions-to-unviewable-pages', () => {
  let Page: PageModel;
  let owner: HydratedDocument<IUserHasId>;
  let member: HydratedDocument<IUserHasId>;
  let outsider: HydratedDocument<IUserHasId>;
  let userGroupId: Types.ObjectId;

  const createUser = (role: string) => {
    const username = `dsup-${role}-${WORKER_ID}`;
    return mongoose.model<IUserHasId>('User').create({
      name: username,
      username,
      email: `${username}@example.com`,
      status: 2,
    });
  };

  const createPage = (name: string, grant: Partial<PageDocument>) =>
    Page.create({
      path: `${PREFIX}/${name}`,
      creator: owner._id,
      lastUpdateUser: owner._id,
      ...grant,
    });

  const subscribe = (
    user: HydratedDocument<IUserHasId>,
    pageId: Types.ObjectId,
    status: SubscriptionStatusType = SubscriptionStatusType.SUBSCRIBE,
  ) =>
    Subscription.subscribeByPageId(
      new Types.ObjectId(user._id),
      pageId,
      status,
    );

  const statusOf = async (
    user: HydratedDocument<IUserHasId>,
    targetId: Types.ObjectId,
  ): Promise<string | undefined> => {
    const subscription = await Subscription.findOne({
      user: user._id,
      target: targetId,
    });
    return subscription?.status;
  };

  beforeAll(async () => {
    await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    [owner, member, outsider] = await Promise.all(
      ['owner', 'member', 'outsider'].map(createUser),
    );
    const userGroup = await UserGroup.create({ name: `dsup-g-${WORKER_ID}` });
    userGroupId = userGroup._id;
    await UserGroupRelation.create({
      relatedGroup: userGroupId,
      relatedUser: member._id,
    });
  });

  afterEach(async () => {
    await Subscription.deleteMany({
      user: { $in: [owner._id, member._id, outsider._id] },
    });
    await Page.deleteMany({ path: new RegExp(`^${PREFIX}/`) });
  });

  afterAll(async () => {
    await UserGroupRelation.deleteMany({ relatedGroup: userGroupId });
    await UserGroup.deleteOne({ _id: userGroupId });
    await mongoose
      .model('User')
      .deleteMany({ _id: { $in: [owner._id, member._id, outsider._id] } });
  });

  it.each([
    ['a public page', { grant: PageGrant.GRANT_PUBLIC }],
    ['a link-only page', { grant: PageGrant.GRANT_RESTRICTED }],
  ])('keeps the subscription to %s', async (_label, grant) => {
    const page = await createPage('viewable', grant);
    await subscribe(outsider, page._id);

    await up();

    expect(await statusOf(outsider, page._id)).toBe(
      SubscriptionStatusType.SUBSCRIBE,
    );
  });

  it('deletes only the subscriptions of those who cannot view a group-only page', async () => {
    const page = await createPage('group-only', {
      grant: PageGrant.GRANT_USER_GROUP,
      grantedGroups: [{ item: userGroupId, type: GroupType.userGroup }],
    });
    await subscribe(member, page._id);
    await subscribe(outsider, page._id);

    await up();

    expect(await statusOf(member, page._id)).toBe(
      SubscriptionStatusType.SUBSCRIBE,
    );
    expect(await statusOf(outsider, page._id)).toBeUndefined();
  });

  it('deletes the subscription to a page that does not exist', async () => {
    const missingPageId = new Types.ObjectId();
    await subscribe(outsider, missingPageId);

    await up();

    expect(await statusOf(outsider, missingPageId)).toBeUndefined();
  });

  it('keeps an unsubscription from a page its user cannot view', async () => {
    const page = await createPage('owner-only', {
      grant: PageGrant.GRANT_OWNER,
      grantedUsers: [owner._id],
    });
    await subscribe(outsider, page._id, SubscriptionStatusType.UNSUBSCRIBE);

    await up();

    expect(await statusOf(outsider, page._id)).toBe(
      SubscriptionStatusType.UNSUBSCRIBE,
    );
  });

  it('keeps a subscription whose target is not a page', async () => {
    const jobId = new Types.ObjectId();
    await Subscription.upsertSubscription(
      outsider._id,
      SupportedTargetModel.MODEL_PAGE_BULK_EXPORT_JOB,
      jobId,
      SubscriptionStatusType.SUBSCRIBE,
    );

    await up();

    expect(await statusOf(outsider, jobId)).toBe(
      SubscriptionStatusType.SUBSCRIBE,
    );
  });

  it('changes nothing when run again', async () => {
    const page = await createPage('public-again', {
      grant: PageGrant.GRANT_PUBLIC,
    });
    await subscribe(outsider, page._id);

    await up();
    await up();

    expect(await statusOf(outsider, page._id)).toBe(
      SubscriptionStatusType.SUBSCRIBE,
    );
  });
});
