import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import type { Request } from 'express';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import type { ApiV3Response } from './interfaces/apiv3-response';
import addCustomFunctionToResponse from './response';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const PUBLIC_PAGE_PATH = `/page-listing-integ-public-${WORKER_ID}`;
const USERNAME = `page-listing-integ-user-${WORKER_ID}`;
const PUBLIC_PAGE_BODY = 'PAGE-LISTING-INTEG-PUBLIC-BODY';
// loginRequired answers 403 (instead of redirecting) only under /_api/
const MOUNT_PATH = '/_api/v3/page-listing';

interface AuthorizedRequest extends Request {
  user?: IUserHasId;
}

describe('GET /page-listing/info', () => {
  let crowi: Crowi;
  let app: express.Application;
  let loggedInUser: IUserHasId;
  let currentUser: IUserHasId | undefined;
  let publicPageId: string;

  const getInfo = (user: IUserHasId | undefined) => {
    currentUser = user;
    return request(app)
      .get(`${MOUNT_PATH}/info`)
      .query({ 'pageIds[]': publicPageId, attachShortBody: true });
  };

  const setGuestMode = async (mode: 'Deny' | 'Readonly'): Promise<void> => {
    await configManager.updateConfig('security:restrictGuestMode', mode, {
      skipPubsub: true,
    });
  };

  beforeAll(async () => {
    crowi = await getInstance();
    const { Page, User } = crowi.models;

    await Page.deleteMany({ path: PUBLIC_PAGE_PATH });
    await User.deleteMany({ username: USERNAME });

    loggedInUser = await User.create({
      name: 'Page Listing Integ User',
      username: USERNAME,
      email: `${USERNAME}@example.com`,
    });

    const publicPage = await Page.create({
      path: PUBLIC_PAGE_PATH,
      grant: PageGrant.GRANT_PUBLIC,
      creator: loggedInUser._id,
      lastUpdateUser: loggedInUser._id,
    });
    publicPageId = String(publicPage._id);

    const revision = await prisma.revisions.create({
      data: {
        pageId: publicPageId,
        body: PUBLIC_PAGE_BODY,
        format: 'markdown',
        authorId: String(loggedInUser._id),
      },
    });
    await Page.updateOne({ _id: publicPage._id }, { revision: revision.id });

    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);

    const { default: routerFactory } = await import('./page-listing');

    app = express();
    app.use(express.json());
    app.use((req: AuthorizedRequest, res: ApiV3Response, next) => {
      if (currentUser != null) {
        req.user = currentUser;
      }
      Object.assign(res, responseHelpers.response);
      next();
    });
    app.use(MOUNT_PATH, routerFactory(crowi));
  }, 60_000);

  // beforeAll may have failed midway, so only clean up what was created.
  afterAll(async () => {
    await configManager.removeConfigs(['security:restrictGuestMode'], {
      skipPubsub: true,
    });
    const { Page, User } = crowi.models;
    if (publicPageId != null) {
      await prisma.revisions.deleteMany({ where: { pageId: publicPageId } });
    }
    await Page.deleteMany({ path: PUBLIC_PAGE_PATH });
    await User.deleteMany({ username: USERNAME });
  });

  describe('when guest access is denied', () => {
    beforeAll(async () => {
      await setGuestMode('Deny');
    });

    it('refuses a request without a user and returns no page data', async () => {
      const response = await getInfo(undefined);

      expect(response.status).toBe(403);
      expect(JSON.stringify(response.body)).not.toContain(publicPageId);
      expect(response.text).not.toContain(PUBLIC_PAGE_BODY);
    });

    it('returns the info to a logged-in user', async () => {
      const response = await getInfo(loggedInUser);

      expect(response.status).toBe(200);
      expect(response.body[publicPageId]).toMatchObject({
        isEmpty: false,
        revisionShortBody: PUBLIC_PAGE_BODY,
      });
    });
  });

  describe('when guest access is allowed (Readonly)', () => {
    beforeAll(async () => {
      await setGuestMode('Readonly');
    });

    it('returns the info of a public page, with its short body, to a request without a user', async () => {
      const response = await getInfo(undefined);

      expect(response.status).toBe(200);
      expect(response.body[publicPageId]).toMatchObject({
        isEmpty: false,
        revisionShortBody: PUBLIC_PAGE_BODY,
      });
    });

    it('returns the info to a logged-in user', async () => {
      const response = await getInfo(loggedInUser);

      expect(response.status).toBe(200);
      expect(response.body[publicPageId]).toMatchObject({
        isEmpty: false,
        revisionShortBody: PUBLIC_PAGE_BODY,
      });
    });
  });
});

describe('GET /page-listing for user pages while security:disableUserPages is toggled', () => {
  const OWNER_NAME = `page-listing-integ-user-pages-owner-${WORKER_ID}`;
  const OTHER_NAME = `page-listing-integ-user-pages-other-${WORKER_ID}`;
  // A direct child of /user, so both ways of listing the children of /user
  // (by its id and by its path) would return it.
  const USER_PAGE_PATH = `/user/${OWNER_NAME}`;
  const FORBIDDEN_PATH = `/page-listing-integ-user-pages-forbidden-${WORKER_ID}`;

  let crowi: Crowi;
  let app: express.Application;
  let owner: IUserHasId;
  let other: IUserHasId;
  // `/user`, `/users` and `/user2` may also exist from other files in this
  // worker, so each check looks for the ids seeded here.
  const ids = {
    usersTop: '',
    userPage: '',
    usersPrefixed: '',
    user2: '',
    forbidden: '',
  };

  const listing = () => request(app).get(`${MOUNT_PATH}/children`);
  const childIdsOf = async (query: Record<string, string>) => {
    const res = await listing().query(query);
    expect(res.status).toBe(200);
    return new Set(
      (res.body.children as { _id: string }[]).map((child) => child._id),
    );
  };

  // The error message of /item does not name the id, so whole answers can
  // be compared.
  const itemAnswerOf = async (id: string) => {
    const res = await request(app).get(`${MOUNT_PATH}/item`).query({ id });
    return { status: res.status, body: res.body };
  };

  const setUserPagesDisabled = (value: boolean) =>
    configManager.updateConfigs({ 'security:disableUserPages': value });

  beforeAll(async () => {
    crowi = await getInstance();
    const { Page, User } = crowi.models;

    await User.deleteMany({ username: { $in: [OWNER_NAME, OTHER_NAME] } });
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

    // Public pages the requester (owner) may see by grant; only the setting
    // can hide the /user ones. The baseline is another user's owner-only page.
    const publicPage = (path: string, parent?: unknown) => ({
      path,
      parent,
      grant: PageGrant.GRANT_PUBLIC,
      creator: owner._id,
      // page info for a non-empty page reads its latest revision id
      revision: new mongoose.Types.ObjectId(),
    });
    const usersTop = await Page.create(publicPage('/user'));
    const [userPage, usersPrefixed, user2, forbidden] = await Page.insertMany([
      publicPage(USER_PAGE_PATH, usersTop._id),
      publicPage('/users'),
      publicPage('/user2'),
      {
        path: FORBIDDEN_PATH,
        grant: PageGrant.GRANT_OWNER,
        grantedUsers: [other._id],
        creator: other._id,
        revision: new mongoose.Types.ObjectId(),
      },
    ]);
    ids.usersTop = String(usersTop._id);
    ids.userPage = String(userPage._id);
    ids.usersPrefixed = String(usersPrefixed._id);
    ids.user2 = String(user2._id);
    ids.forbidden = String(forbidden._id);

    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);

    const { default: routerFactory } = await import('./page-listing');

    app = express();
    app.use(express.json());
    app.use((req: AuthorizedRequest, res: ApiV3Response, next) => {
      req.user = owner;
      Object.assign(res, responseHelpers.response);
      next();
    });
    app.use(MOUNT_PATH, routerFactory(crowi));
  });

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    const { Page, User } = crowi.models;
    await Page.deleteMany({ _id: { $in: Object.values(ids) } });
    await User.deleteMany({ _id: { $in: [owner._id, other._id] } });
  });

  describe('/info', () => {
    it('leaves the user page out of the map, as it leaves out a page the owner cannot view, while the setting is on', async () => {
      await setUserPagesDisabled(true);

      const byIds = await request(app)
        .get(`${MOUNT_PATH}/info`)
        .query({
          'pageIds[]': [ids.userPage, ids.usersTop, ids.forbidden, ids.user2],
        });
      const byUserPagePath = await request(app)
        .get(`${MOUNT_PATH}/info`)
        .query({ path: USER_PAGE_PATH });
      const byForbiddenPath = await request(app)
        .get(`${MOUNT_PATH}/info`)
        .query({ path: FORBIDDEN_PATH });

      expect(byIds.status).toBe(200);
      expect(Object.keys(byIds.body)).toEqual([ids.user2]);
      expect(byUserPagePath.status).toBe(byForbiddenPath.status);
      expect(byUserPagePath.body).toEqual(byForbiddenPath.body);
      expect(byUserPagePath.body).toEqual({});
    });

    it('returns the info of the user pages again once the setting is turned back off', async () => {
      await setUserPagesDisabled(true);
      await setUserPagesDisabled(false);

      const res = await request(app)
        .get(`${MOUNT_PATH}/info`)
        .query({ 'pageIds[]': [ids.userPage, ids.usersTop] });

      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(
        [ids.userPage, ids.usersTop].sort(),
      );
    });
  });

  describe('/item', () => {
    it.each([
      ['a page under /user', () => ids.userPage],
      ['/user itself', () => ids.usersTop],
    ])('answers %s exactly as it answers a page the owner cannot view while the setting is on', async (_label, id) => {
      await setUserPagesDisabled(true);

      const userPageAnswer = await itemAnswerOf(id());
      const forbiddenAnswer = await itemAnswerOf(ids.forbidden);

      expect(forbiddenAnswer.status).toBe(404);
      expect(userPageAnswer).toEqual(forbiddenAnswer);
    });

    it('returns the user page again once the setting is turned back off', async () => {
      await setUserPagesDisabled(true);
      await setUserPagesDisabled(false);

      const res = await request(app)
        .get(`${MOUNT_PATH}/item`)
        .query({ id: ids.userPage });

      expect(res.status).toBe(200);
      expect(res.body.item).toMatchObject({
        _id: ids.userPage,
        path: USER_PAGE_PATH,
      });
    });
  });

  describe('/children', () => {
    it('lists /users and /user2 but not /user under the root while the setting is on', async () => {
      await setUserPagesDisabled(true);

      const children = await childIdsOf({ path: '/' });

      expect(children.has(ids.usersTop)).toBe(false);
      expect(children.has(ids.usersPrefixed)).toBe(true);
      expect(children.has(ids.user2)).toBe(true);
    });

    it.each([
      ['its id', () => ({ id: ids.usersTop })],
      ['its path', () => ({ path: '/user' })],
    ])('lists no child of /user, looked up by %s, while the setting is on', async (_label, query) => {
      await setUserPagesDisabled(true);

      expect(await childIdsOf(query())).toEqual(new Set());
    });

    it('lists /user and its children again once the setting is turned back off', async () => {
      await setUserPagesDisabled(true);
      await setUserPagesDisabled(false);

      expect((await childIdsOf({ path: '/' })).has(ids.usersTop)).toBe(true);
      expect(await childIdsOf({ id: ids.usersTop })).toEqual(
        new Set([ids.userPage]),
      );
    });
  });
});
