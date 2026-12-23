/**
 * Integration coverage for PUT /page on user pages and `security:disableUserPages`.
 *
 * The update handlers, the viewer-filtered page lookup and the config run for
 * real against the Crowi/Mongo test instance. Only authentication, activity and
 * notification boundaries are isolated.
 */

import { type IUserHasId, PageGrant } from '@growi/core';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose, { type HydratedDocument } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument } from '~/server/models/page';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { prisma } from '~/utils/prisma';

import { updatePageHandlersFactory } from './update-page';

type AuthenticatedRequest = Request & {
  user?: HydratedDocument<IUserHasId>;
};

const passthroughMiddleware = (
  _req: Request,
  _res: Response,
  next: NextFunction,
) => next();

const addTestActivity = (_req: Request, res: Response, next: NextFunction) => {
  res.locals.activity = { _id: '507f1f77bcf86cd799439011' };
  next();
};

vi.mock('~/server/middlewares/access-token-parser', () => ({
  accessTokenParser: () => passthroughMiddleware,
}));

vi.mock('~/server/middlewares/login-required', () => ({
  default: () => passthroughMiddleware,
}));

vi.mock('~/server/middlewares/add-activity', () => ({
  generateAddActivityMiddleware: () => addTestActivity,
}));

const REQUESTER_USERNAME = 'update-page-user-pages-integ-requester';
const USER_PAGE_PATH = `/user/${REQUESTER_USERNAME}/update-target`;
const UPDATED_BODY = 'updated body';
const PRIVATE_PAGE_PATH = '/update-page-user-pages-integ-private';

describe('PUT /page on a user page', () => {
  let app: express.Application;
  let crowi: Crowi;
  let userPage: HydratedDocument<PageDocument>;
  let unviewablePage: HydratedDocument<PageDocument>;
  let disableUserPagesInDbBefore: boolean | undefined;

  const setUserPagesDisabled = (value: boolean) =>
    crowi.configManager.updateConfigs({ 'security:disableUserPages': value });

  const putUpdate = (pageId: string) =>
    request(app)
      .put('/')
      .send({ pageId, body: UPDATED_BODY, origin: 'editor' })
      .timeout({ deadline: 3_000 });

  const removeFixtures = async (): Promise<void> => {
    const { Page } = crowi.models;
    const ids = (
      await Page.find({ path: { $in: [USER_PAGE_PATH, PRIVATE_PAGE_PATH] } })
    ).map((page) => page._id.toString());
    await prisma.revisions.deleteMany({ where: { pageId: { in: ids } } });
    await Page.deleteMany({
      path: { $in: [USER_PAGE_PATH, PRIVATE_PAGE_PATH] },
    });
  };

  beforeAll(async () => {
    crowi = await getInstance();
    const { Page } = crowi.models;
    const User = mongoose.model<IUserHasId>('User');

    disableUserPagesInDbBefore = crowi.configManager.getConfig(
      'security:disableUserPages',
    );

    await User.deleteMany({
      username: { $in: [REQUESTER_USERNAME, `${REQUESTER_USERNAME}-other`] },
    });
    const requester = await User.create({
      name: REQUESTER_USERNAME,
      username: REQUESTER_USERNAME,
      email: `${REQUESTER_USERNAME}@example.com`,
    });
    const other = await User.create({
      name: `${REQUESTER_USERNAME}-other`,
      username: `${REQUESTER_USERNAME}-other`,
      email: `${REQUESTER_USERNAME}-other@example.com`,
    });

    await removeFixtures();
    const initialRevisionId = new mongoose.Types.ObjectId();
    userPage = await Page.create({
      path: USER_PAGE_PATH,
      grant: PageGrant.GRANT_PUBLIC,
      creator: requester._id,
      revision: initialRevisionId,
    });
    await prisma.revisions.create({
      data: {
        id: initialRevisionId.toString(),
        pageId: userPage._id.toString(),
        body: 'initial body',
        origin: 'editor',
        format: 'markdown',
        authorId: requester._id.toString(),
      },
    });
    unviewablePage = await Page.create({
      path: PRIVATE_PAGE_PATH,
      grant: PageGrant.GRANT_OWNER,
      grantedUsers: [other._id],
      creator: other._id,
    });

    vi.spyOn(crowi.events.activity, 'emit').mockReturnValue(true);

    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);

    app = express();
    app.use(express.json());
    app.use((_req, res, next) => {
      Object.assign(res, responseHelpers.response);
      next();
    });
    app.use((req: AuthenticatedRequest, _res, next) => {
      req.user = requester;
      next();
    });
    app.put('/', updatePageHandlersFactory(crowi));
  }, 120_000);

  beforeEach(async () => {
    await setUserPagesDisabled(false);
  });

  afterAll(async () => {
    try {
      await removeFixtures();
      await crowi.models.User.deleteMany({
        username: { $in: [REQUESTER_USERNAME, `${REQUESTER_USERNAME}-other`] },
      });
    } finally {
      try {
        await crowi.configManager.updateConfigs(
          { 'security:disableUserPages': disableUserPagesInDbBefore },
          { removeIfUndefined: true },
        );
      } finally {
        vi.restoreAllMocks();
      }
    }
  });

  it('refuses the update like a page the requester cannot view while user pages are disabled', async () => {
    await setUserPagesDisabled(true);

    const userPageResponse = await putUpdate(userPage._id.toString());
    const unviewableResponse = await putUpdate(unviewablePage._id.toString());

    expect(userPageResponse.status).toBe(400);
    expect(userPageResponse.body.errors[0].code).toBe('notfound_or_forbidden');
    expect(userPageResponse.status).toBe(unviewableResponse.status);
    expect(userPageResponse.body.errors[0].code).toBe(
      unviewableResponse.body.errors[0].code,
    );
    expect(
      await prisma.revisions.count({
        where: { pageId: userPage._id.toString(), body: UPDATED_BODY },
      }),
    ).toBe(0);
  });

  it('lets the update reach the page again once user pages are enabled', async () => {
    await setUserPagesDisabled(true);
    await putUpdate(userPage._id.toString());
    await setUserPagesDisabled(false);

    const response = await putUpdate(userPage._id.toString());

    expect(response.status).toBe(201);
    expect(
      await prisma.revisions.count({
        where: { pageId: userPage._id.toString(), body: UPDATED_BODY },
      }),
    ).toBe(1);
  });
});
