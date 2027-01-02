/**
 * GET /_api/pages.getPageTag answers only for a page the viewer can see,
 * through the shared viewer condition (security:disableUserPages included).
 *
 * The real handler and Page model run; only the authenticated user is
 * injected. A page the viewer cannot see answers exactly as a page that does
 * not exist, so the reply gives away neither the tags nor the page's
 * existence.
 */

import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import express, { type Request } from 'express';
import mongoose, { type HydratedDocument, Types } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import { setup } from './page';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const OWNER_NAME = `get-page-tag-owner-${WORKER_ID}`;
const OTHER_NAME = `get-page-tag-other-${WORKER_ID}`;
const USER_PAGE_PATH = `/user/${OWNER_NAME}/tagged`;
const PUBLIC_PATH = `/get-page-tag-integ-${WORKER_ID}/public`;
const SECRET_PATH = `/get-page-tag-integ-${WORKER_ID}/secret`;
const USER_PAGE_TAG = `user-page-tag-${WORKER_ID}`;
const PUBLIC_TAG = `public-tag-${WORKER_ID}`;
const SECRET_TAG = `secret-tag-${WORKER_ID}`;

describe('GET /_api/pages.getPageTag', () => {
  let crowi: Crowi;
  let app: express.Application;
  let Page: PageModel;
  let owner: HydratedDocument<IUserHasId>;
  let other: HydratedDocument<IUserHasId>;
  let viewer: HydratedDocument<IUserHasId> | null;
  let userPageId: string;
  let publicPageId: string;
  let secretPageId: string;

  const seedTaggedPage = async (
    path: string,
    grant: PageGrant,
    creator: HydratedDocument<IUserHasId>,
    tag: string,
  ): Promise<string> => {
    const page = await Page.create({
      path,
      grant,
      grantedUsers: grant === PageGrant.GRANT_OWNER ? [creator._id] : [],
      creator: creator._id,
      lastUpdateUser: creator._id,
    });
    const pageId = String(page._id);
    await prisma.pagetagrelations.updatePageTags(pageId, [tag]);
    return pageId;
  };

  const getPageTagAs = async (
    user: HydratedDocument<IUserHasId> | null,
    pageId: string,
  ) => {
    viewer = user;
    const res = await request(app)
      .get('/_api/pages.getPageTag')
      .query({ pageId });
    return { status: res.status, body: res.body };
  };

  const setUserPagesDisabled = (value: boolean) =>
    configManager.updateConfigs({ 'security:disableUserPages': value });

  beforeAll(async () => {
    crowi = await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    const User = mongoose.model<IUserHasId>('User');

    await User.deleteMany({ username: { $in: [OWNER_NAME, OTHER_NAME] } });
    await Page.deleteMany({
      path: { $in: [USER_PAGE_PATH, PUBLIC_PATH, SECRET_PATH] },
    });
    owner = await User.create({
      name: OWNER_NAME,
      username: OWNER_NAME,
      email: `${OWNER_NAME}@example.com`,
    });
    other = await User.create({
      name: OTHER_NAME,
      username: OTHER_NAME,
      email: `${OTHER_NAME}@example.com`,
    });

    // The user page is public and the owner's own, so only the setting can
    // hide it from the owner.
    userPageId = await seedTaggedPage(
      USER_PAGE_PATH,
      PageGrant.GRANT_PUBLIC,
      owner,
      USER_PAGE_TAG,
    );
    publicPageId = await seedTaggedPage(
      PUBLIC_PATH,
      PageGrant.GRANT_PUBLIC,
      other,
      PUBLIC_TAG,
    );
    secretPageId = await seedTaggedPage(
      SECRET_PATH,
      PageGrant.GRANT_OWNER,
      other,
      SECRET_TAG,
    );

    const { getPageTag } = setup(crowi, undefined).api;
    app = express();
    app.get(
      '/_api/pages.getPageTag',
      (req: Request & { user?: IUserHasId | null }, _res, next) => {
        req.user = viewer;
        next();
      },
      getPageTag,
    );
  });

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    const pageIds = [userPageId, publicPageId, secretPageId];
    await prisma.pagetagrelations.deleteMany({
      where: { relatedPageId: { in: pageIds } },
    });
    await prisma.tags.deleteMany({
      where: { name: { in: [USER_PAGE_TAG, PUBLIC_TAG, SECRET_TAG] } },
    });
    await Page.deleteMany({ _id: { $in: pageIds } });
    await mongoose
      .model('User')
      .deleteMany({ _id: { $in: [owner._id, other._id] } });
  });

  it('answers for a user page as for a page the viewer cannot see, and as for a missing page, while the setting is on', async () => {
    await setUserPagesDisabled(true);

    const userPageAnswer = await getPageTagAs(owner, userPageId);
    const secretAnswer = await getPageTagAs(owner, secretPageId);
    const missingAnswer = await getPageTagAs(
      owner,
      new Types.ObjectId().toString(),
    );

    expect(userPageAnswer).toEqual(secretAnswer);
    expect(userPageAnswer).toEqual(missingAnswer);
    expect(JSON.stringify(userPageAnswer)).not.toContain(USER_PAGE_TAG);
  });

  it('returns the tags of a user page again once the setting is turned back off', async () => {
    await setUserPagesDisabled(true);
    await setUserPagesDisabled(false);

    const answer = await getPageTagAs(owner, userPageId);

    expect(answer).toEqual({
      status: 200,
      body: { ok: true, tags: [USER_PAGE_TAG] },
    });
  });

  it('returns the tags of a page outside /user to its viewer while the setting is on', async () => {
    await setUserPagesDisabled(true);

    const answer = await getPageTagAs(owner, publicPageId);

    expect(answer).toEqual({
      status: 200,
      body: { ok: true, tags: [PUBLIC_TAG] },
    });
  });

  it('answers for an owner-only page of another user as for a missing page, and returns its tags to its owner', async () => {
    const strangerAnswer = await getPageTagAs(owner, secretPageId);
    const missingAnswer = await getPageTagAs(
      owner,
      new Types.ObjectId().toString(),
    );
    const ownerAnswer = await getPageTagAs(other, secretPageId);

    expect(strangerAnswer).toEqual(missingAnswer);
    expect(JSON.stringify(strangerAnswer)).not.toContain(SECRET_TAG);
    expect(ownerAnswer.body.tags).toEqual([SECRET_TAG]);
  });

  it('returns the tags of a public page to a guest but not those of an owner-only page', async () => {
    const publicAnswer = await getPageTagAs(null, publicPageId);
    const secretAnswer = await getPageTagAs(null, secretPageId);
    const missingAnswer = await getPageTagAs(
      null,
      new Types.ObjectId().toString(),
    );

    expect(publicAnswer.body.tags).toEqual([PUBLIC_TAG]);
    expect(secretAnswer).toEqual(missingAnswer);
    expect(JSON.stringify(secretAnswer)).not.toContain(SECRET_TAG);
  });

  it('answers a pageId given as a query operator as for a missing page', async () => {
    viewer = owner;
    const res = await request(app)
      .get('/_api/pages.getPageTag')
      .query({ 'pageId[$ne]': secretPageId });
    const missingAnswer = await getPageTagAs(
      owner,
      new Types.ObjectId().toString(),
    );

    expect({ status: res.status, body: res.body }).toEqual(missingAnswer);
  });
});
