/**
 * Integration coverage for POST /page under /user and `security:disableUserPages`.
 *
 * The create-page handlers, the page service and the config run for real against
 * the Crowi/Mongo test instance. Only authentication, activity, and notification
 * boundaries are isolated (the activity-ordering contract is covered by
 * create-page.integ.ts, which needs the real add-activity middleware).
 */

import { type IUserHasId, PageGrant } from '@growi/core';
import { ConfigSource } from '@growi/core/dist/interfaces';
import { escapeStringForMongoRegex } from '@growi/core/dist/utils';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose, { type HydratedDocument } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument } from '~/server/models/page';
import PageOperation from '~/server/models/page-operation';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { prisma } from '~/utils/prisma';

import { createPageHandlersFactory } from './create-page';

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

const REQUESTER_USERNAME = 'create-page-user-pages-integ-requester';
const USER_HOME = `/user/${REQUESTER_USERNAME}`;
const CREATED_PATH = `${USER_HOME}/created`;
const MISSING_OWNER_USER_PAGE =
  '/user/create-page-user-pages-integ-missing-owner/page';

// A create under the requester's home also creates the empty /user ancestor when
// it is missing; cleanup removes it again, or puts its descendantCount back.
const userHomePathPattern = new RegExp(
  `^${escapeStringForMongoRegex(USER_HOME)}(/|$)`,
);

describe('POST /page under /user', () => {
  let app: express.Application;
  let crowi: Crowi;
  let requester: HydratedDocument<IUserHasId>;
  let rootPage: HydratedDocument<PageDocument>;
  let rootPageWasCreated = false;
  let rootDescendantCount: number;
  let userTopPageDescendantCount: number | null;
  let isV5CompatibleInDbBefore: boolean | undefined;
  let disableUserPagesInDbBefore: boolean | undefined;

  const setUserPagesDisabled = (value: boolean) =>
    crowi.configManager.updateConfig('security:disableUserPages', value);

  const postCreate = (path: string) =>
    request(app)
      .post('/')
      .send({ path, body: 'created body' })
      .timeout({ deadline: 3_000 });

  const waitForPageOperationToSettle = async (
    path: string,
    maxWaitMs = 10_000,
  ): Promise<void> => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < maxWaitMs) {
      // biome-ignore lint/performance/noAwaitInLoops: polling must observe each completed database read before retrying
      if ((await PageOperation.findOne({ fromPath: path })) == null) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(
      `PageOperation for ${path} did not settle within ${maxWaitMs}ms`,
    );
  };

  const removeFixtures = async (): Promise<void> => {
    const { Page } = crowi.models;
    const fixturePageIds = (
      await Page.find({ path: userHomePathPattern }, { _id: 1 })
    ).map((page) => page._id.toString());

    await PageOperation.deleteMany({
      $or: [{ fromPath: userHomePathPattern }, { toPath: userHomePathPattern }],
    });
    await prisma.revisions.deleteMany({
      where: { pageId: { in: fixturePageIds } },
    });
    await Page.deleteMany({ path: userHomePathPattern });

    if (userTopPageDescendantCount === null) {
      await Page.deleteMany({ path: '/user' });
    } else if (userTopPageDescendantCount != null) {
      await Page.updateOne(
        { path: '/user' },
        { $set: { descendantCount: userTopPageDescendantCount } },
      );
    }
    if (rootDescendantCount != null) {
      await Page.updateOne(
        { _id: rootPage._id },
        { $set: { descendantCount: rootDescendantCount } },
      );
    }
  };

  beforeAll(async () => {
    crowi = await getInstance();
    const { Page } = crowi.models;
    const User = mongoose.model<IUserHasId>('User');

    isV5CompatibleInDbBefore = crowi.configManager.getConfig(
      'app:isV5Compatible',
      ConfigSource.db,
    );
    disableUserPagesInDbBefore = crowi.configManager.getConfig(
      'security:disableUserPages',
      ConfigSource.db,
    );
    await crowi.configManager.updateConfig('app:isV5Compatible', true);

    await User.deleteMany({ username: REQUESTER_USERNAME });

    const existingRootPage = await Page.findOne({ path: '/' });
    rootPage =
      existingRootPage ??
      (await Page.create({ path: '/', grant: PageGrant.GRANT_PUBLIC }));
    rootPageWasCreated = existingRootPage == null;

    requester = await User.create({
      name: REQUESTER_USERNAME,
      username: REQUESTER_USERNAME,
      email: `${REQUESTER_USERNAME}@example.com`,
    });

    await crowi.setUpGlobalNotification();
    vi.spyOn(crowi.globalNotificationService, 'fire').mockResolvedValue(
      undefined,
    );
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
    app.post('/', createPageHandlersFactory(crowi));

    rootDescendantCount =
      (await Page.findById(rootPage._id))?.descendantCount ?? 0;
    userTopPageDescendantCount =
      (await Page.findOne({ path: '/user' }))?.descendantCount ?? null;
    await removeFixtures();
  }, 120_000);

  beforeEach(async () => {
    await setUserPagesDisabled(false);
  });

  afterEach(async () => {
    try {
      await removeFixtures();
    } finally {
      await crowi.configManager.updateConfigs(
        { 'security:disableUserPages': disableUserPagesInDbBefore },
        { removeIfUndefined: true },
      );
    }
  });

  afterAll(async () => {
    try {
      await removeFixtures();
      await crowi.models.User.deleteMany({ username: REQUESTER_USERNAME });
      if (rootPageWasCreated) {
        await crowi.models.Page.deleteOne({ _id: rootPage._id });
      }
    } finally {
      try {
        await crowi.configManager.updateConfigs(
          {
            'app:isV5Compatible': isV5CompatibleInDbBefore,
            'security:disableUserPages': disableUserPagesInDbBefore,
          },
          { removeIfUndefined: true },
        );
      } finally {
        vi.restoreAllMocks();
      }
    }
  });

  it('refuses a path under /user while user pages are disabled', async () => {
    await setUserPagesDisabled(true);

    const response = await postCreate(CREATED_PATH);

    expect(response.status).toBe(400);
    expect(response.body.errors).toEqual([
      expect.objectContaining({ message: 'User pages are disabled' }),
    ]);
    expect(await crowi.models.Page.exists({ path: CREATED_PATH })).toBeNull();
  });

  it('answers that user pages are disabled under a user home whose owner does not exist', async () => {
    await setUserPagesDisabled(true);

    const response = await postCreate(MISSING_OWNER_USER_PAGE);

    expect(response.status).toBe(400);
    expect(response.body.errors).toEqual([
      expect.objectContaining({ message: 'User pages are disabled' }),
    ]);
  });

  it('creates a page under /user while user pages are enabled', async () => {
    const response = await postCreate(CREATED_PATH);

    expect(response.status).toBe(201);
    expect(response.body.page.path).toBe(CREATED_PATH);
    await waitForPageOperationToSettle(CREATED_PATH);
  });

  it('refuses a path under a user home whose owner does not exist while user pages are enabled', async () => {
    const response = await postCreate(MISSING_OWNER_USER_PAGE);

    expect(response.status).toBe(400);
    expect(response.body.errors).toEqual([
      expect.objectContaining({
        message:
          "Unable to create a page under a non-existent user's user page",
      }),
    ]);
    expect(
      await crowi.models.Page.exists({ path: MISSING_OWNER_USER_PAGE }),
    ).toBeNull();
  });
});
