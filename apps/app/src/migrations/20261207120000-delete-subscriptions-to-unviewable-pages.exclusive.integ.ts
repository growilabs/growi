import {
  GroupType,
  type IUserHasId,
  PageGrant,
  SubscriptionStatusType,
} from '@growi/core';
import mongoose, { type HydratedDocument, Types } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import ExternalUserGroupRelation from '~/features/external-user-group/server/models/external-user-group-relation';
import { SupportedTargetModel } from '~/interfaces/activity';
import type { PageDocument, PageModel } from '~/server/models/page';
import Subscription from '~/server/models/subscription';
import UserGroup from '~/server/models/user-group';
import UserGroupRelation from '~/server/models/user-group-relation';
import { prisma } from '~/utils/prisma';

import { up } from './20261207120000-delete-subscriptions-to-unviewable-pages';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const PREFIX = `/delete-subscriptions-to-unviewable-pages-integ-${WORKER_ID}`;

describe('delete-subscriptions-to-unviewable-pages', () => {
  let Page: PageModel;
  let owner: HydratedDocument<IUserHasId>;
  let member: HydratedDocument<IUserHasId>;
  let externalMember: HydratedDocument<IUserHasId>;
  let outsider: HydratedDocument<IUserHasId>;
  let userGroupId: Types.ObjectId;
  let externalGroupId: Types.ObjectId;

  const allUsers = () => [owner, member, externalMember, outsider];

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
    [owner, member, externalMember, outsider] = await Promise.all(
      ['owner', 'member', 'external-member', 'outsider'].map(createUser),
    );
    const userGroup = await UserGroup.create({ name: `dsup-g-${WORKER_ID}` });
    userGroupId = userGroup._id;
    await UserGroupRelation.create({
      relatedGroup: userGroupId,
      relatedUser: member._id,
    });
    const externalGroup = await prisma.externalusergroups.create({
      data: {
        name: `dsup-eg-${WORKER_ID}`,
        externalId: `dsup-eg-${WORKER_ID}`,
        provider: 'ldap',
      },
    });
    externalGroupId = new Types.ObjectId(externalGroup.id);
    await ExternalUserGroupRelation.create({
      relatedGroup: externalGroupId,
      relatedUser: externalMember._id,
    });
  });

  afterEach(async () => {
    await Subscription.deleteMany({
      user: { $in: allUsers().map((user) => user._id) },
    });
    await Page.deleteMany({ path: new RegExp(`^${PREFIX}/`) });
  });

  afterAll(async () => {
    await UserGroupRelation.deleteMany({ relatedGroup: userGroupId });
    await UserGroup.deleteOne({ _id: userGroupId });
    await ExternalUserGroupRelation.deleteMany({
      relatedGroup: externalGroupId,
    });
    await prisma.externalusergroups.delete({
      where: { id: externalGroupId.toString() },
    });
    await mongoose
      .model('User')
      .deleteMany({ _id: { $in: allUsers().map((user) => user._id) } });
  });

  const remainingSubscribers = async (
    pageId: Types.ObjectId,
  ): Promise<string[]> => {
    const statuses = await Promise.all(
      allUsers().map((user) => statusOf(user, pageId)),
    );
    return allUsers()
      .filter((_user, i) => statuses[i] === SubscriptionStatusType.SUBSCRIBE)
      .map((user) => user.username);
  };

  it.each([
    [
      'a public page',
      (): Partial<PageDocument> => ({ grant: PageGrant.GRANT_PUBLIC }),
      () => allUsers(),
    ],
    [
      'an empty page',
      (): Partial<PageDocument> => ({
        grant: PageGrant.GRANT_PUBLIC,
        isEmpty: true,
      }),
      () => allUsers(),
    ],
    [
      'a link-only page',
      (): Partial<PageDocument> => ({ grant: PageGrant.GRANT_RESTRICTED }),
      () => allUsers(),
    ],
    [
      'an owner-only page',
      (): Partial<PageDocument> => ({
        grant: PageGrant.GRANT_OWNER,
        grantedUsers: [owner._id],
      }),
      () => [owner],
    ],
    [
      'a page granted to a user group',
      (): Partial<PageDocument> => ({
        grant: PageGrant.GRANT_USER_GROUP,
        grantedGroups: [{ item: userGroupId, type: GroupType.userGroup }],
      }),
      () => [member],
    ],
    [
      'a page granted to an external user group',
      (): Partial<PageDocument> => ({
        grant: PageGrant.GRANT_USER_GROUP,
        grantedGroups: [
          { item: externalGroupId, type: GroupType.externalUserGroup },
        ],
      }),
      () => [externalMember],
    ],
    [
      'a page granted to groups of both types',
      (): Partial<PageDocument> => ({
        grant: PageGrant.GRANT_USER_GROUP,
        grantedGroups: [
          { item: userGroupId, type: GroupType.userGroup },
          { item: externalGroupId, type: GroupType.externalUserGroup },
        ],
      }),
      () => [member, externalMember],
    ],
  ])('keeps exactly the subscriptions of those who can view %s', async (_label, grant, getViewers) => {
    const page = await createPage('subscribed-by-all', grant());
    await Promise.all(allUsers().map((user) => subscribe(user, page._id)));

    await up();

    const viewerNames = getViewers().map((user) => user.username);
    expect(await remainingSubscribers(page._id)).toEqual(viewerNames);
  });

  it('keeps the subscriptions to a page stored without a grant, which the page view treats as public', async () => {
    const { insertedId } = await Page.collection.insertOne({
      path: `${PREFIX}/legacy-without-grant`,
      creator: owner._id,
    });
    await subscribe(outsider, insertedId);

    await up();

    expect(await statusOf(outsider, insertedId)).toBe(
      SubscriptionStatusType.SUBSCRIBE,
    );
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
