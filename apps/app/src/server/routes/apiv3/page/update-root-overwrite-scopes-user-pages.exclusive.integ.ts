/**
 * Integration coverage for saving `/` with overwriteScopesOfDescendants under
 * `security:disableUserPages`.
 *
 * The update handlers, the page service and the descendants' grant rewrite run
 * for real against the Crowi/Mongo test instance. Only authentication, activity
 * and notification boundaries are isolated.
 */

import { type IUserHasId, Origin, PageGrant } from '@growi/core';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose, { type HydratedDocument, Types } from 'mongoose';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import PageOperation from '~/server/models/page-operation';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import type { GlobalNotificationService } from '~/server/service/global-notification';
import { prisma } from '~/utils/prisma';

import { updatePageHandlersFactory } from './update-page';

// Exclusive: overwriting the scopes from `/` rewrites every page below it, so
// this file needs a database whose page tree holds only its own fixtures.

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

const REQUESTER_USERNAME = 'updateRootOverwriteScopesRequester';
const WIKI_PAGE_PATH = '/zz-update-root-overwrite-scopes';
const USER_PAGE_PATHS = [
  `/user/${REQUESTER_USERNAME}`,
  `/user/${REQUESTER_USERNAME}/memo`,
];

describe.each([
  { tree: 'pages on the v5 page tree', isV5Compatible: true },
  { tree: 'v4 legacy pages', isV5Compatible: false },
])('PUT /page on / overwriting the scopes of $tree', ({ isV5Compatible }) => {
  let app: express.Application;
  let crowi: Crowi;
  let Page: PageModel;
  let requester: HydratedDocument<IUserHasId>;
  let rootBefore: Record<string, unknown> | null;
  let globalNotificationServiceBefore: Crowi['globalNotificationService'];
  let rootRevisionIdsBefore: string[];
  let configsInDbBefore: {
    'security:disableUserPages': boolean | undefined;
    'app:isV5Compatible': boolean | undefined;
  };
  const onSyncDescendantsUpdate = vi.fn();

  const setUserPagesDisabled = (value: boolean) =>
    crowi.configManager.updateConfigs({ 'security:disableUserPages': value });

  const clearPagesBelowRoot = async (): Promise<void> => {
    await Page.deleteMany({ path: { $ne: '/' } });
    await PageOperation.deleteMany({});
  };

  const createOwnedPage = (path: string, parent: Types.ObjectId | null) =>
    Page.create({
      path,
      parent,
      grant: PageGrant.GRANT_OWNER,
      grantedUsers: [requester._id],
      creator: requester._id,
    });

  // `/` with a revision of its own, an owner-only wiki page and the
  // requester's owner-only user pages; legacy pages have no parent.
  const seedTree = async (): Promise<HydratedDocument<PageDocument>> => {
    const root = await Page.findOne({ path: '/' }).orFail();
    const revisionId = new Types.ObjectId().toHexString();
    await prisma.revisions.create({
      data: {
        id: revisionId,
        pageId: root._id.toString(),
        body: 'root body',
        origin: Origin.Editor,
        format: 'markdown',
        authorId: requester._id.toString(),
      },
    });
    await Page.updateOne({ _id: root._id }, { revision: revisionId });

    const parentOf = (page: { _id: Types.ObjectId }) =>
      isV5Compatible ? page._id : null;
    await createOwnedPage(WIKI_PAGE_PATH, parentOf(root));
    const userTop = isV5Compatible
      ? await Page.create({
          path: '/user',
          parent: root._id,
          isEmpty: true,
          grant: PageGrant.GRANT_PUBLIC,
        })
      : root;
    const home = await createOwnedPage(USER_PAGE_PATHS[0], parentOf(userTop));
    await createOwnedPage(USER_PAGE_PATHS[1], parentOf(home));

    return Page.findOne({ path: '/' }).orFail();
  };

  const saveRootOverwritingScopes = async (): Promise<void> => {
    const root = await seedTree();
    const response = await request(app)
      .put('/')
      .send({
        pageId: root._id.toString(),
        revisionId: root.revision?.toString(),
        body: 'root body updated',
        origin: Origin.Editor,
        overwriteScopesOfDescendants: true,
      })
      .timeout({ deadline: 3_000 });
    expect(response.status).toBe(201);
    // The descendants are rewritten after the response is sent.
    await vi.waitFor(() => {
      expect(onSyncDescendantsUpdate).toHaveBeenCalled();
    });
  };

  const findGrantByPath = async (path: string) => {
    const page = await Page.findOne({ path }).orFail().lean();
    return {
      grant: page.grant,
      grantedUsers: page.grantedUsers.map((id) => id.toString()),
    };
  };

  beforeAll(async () => {
    crowi = await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    const User = mongoose.model<IUserHasId>('User');

    configsInDbBefore = {
      'security:disableUserPages': crowi.configManager.getConfig(
        'security:disableUserPages',
      ),
      'app:isV5Compatible': crowi.configManager.getConfig('app:isV5Compatible'),
    };
    await crowi.configManager.updateConfigs({
      'app:isV5Compatible': isV5Compatible,
    });

    if ((await Page.findOne({ path: '/' })) == null) {
      await Page.create({ path: '/', grant: PageGrant.GRANT_PUBLIC });
    }
    const root = await Page.findOne({ path: '/' }).orFail().lean();
    rootBefore = root;
    rootRevisionIdsBefore = (
      await prisma.revisions.findMany({
        where: { pageId: root._id.toString() },
        select: { id: true },
      })
    ).map((revision) => revision.id);

    await User.deleteMany({ username: REQUESTER_USERNAME });
    requester = await User.create({
      name: REQUESTER_USERNAME,
      username: REQUESTER_USERNAME,
      email: `${REQUESTER_USERNAME}@example.com`,
    });

    vi.spyOn(crowi.events.activity, 'emit').mockReturnValue(true);
    globalNotificationServiceBefore = crowi.globalNotificationService;
    crowi.globalNotificationService = mock<GlobalNotificationService>();
    crowi.events.page.on('syncDescendantsUpdate', onSyncDescendantsUpdate);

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
  });

  beforeEach(async () => {
    await clearPagesBelowRoot();
    onSyncDescendantsUpdate.mockClear();
  });

  afterAll(async () => {
    try {
      crowi.events.page.off('syncDescendantsUpdate', onSyncDescendantsUpdate);
      crowi.globalNotificationService = globalNotificationServiceBefore;
      await clearPagesBelowRoot();
      if (rootBefore != null) {
        const rootId = rootBefore._id as Types.ObjectId;
        await Page.replaceOne({ _id: rootId }, rootBefore);
        await prisma.revisions.deleteMany({
          where: {
            pageId: rootId.toString(),
            id: { notIn: rootRevisionIdsBefore },
          },
        });
      }
      await mongoose.model('User').deleteMany({ username: REQUESTER_USERNAME });
    } finally {
      try {
        await crowi.configManager.updateConfigs(configsInDbBefore, {
          removeIfUndefined: true,
        });
      } finally {
        vi.restoreAllMocks();
      }
    }
  });

  it('rewrites the pages other than user pages and leaves the user pages as they were while the setting is on', async () => {
    await setUserPagesDisabled(true);

    await saveRootOverwritingScopes();

    expect(await findGrantByPath(WIKI_PAGE_PATH)).toEqual({
      grant: PageGrant.GRANT_PUBLIC,
      grantedUsers: [],
    });
    for (const path of USER_PAGE_PATHS) {
      // biome-ignore lint/performance/noAwaitInLoops: a few sequential reads
      expect(await findGrantByPath(path)).toEqual({
        grant: PageGrant.GRANT_OWNER,
        grantedUsers: [requester._id.toString()],
      });
    }
  });

  it('rewrites the user pages too while the setting is off', async () => {
    await setUserPagesDisabled(false);

    await saveRootOverwritingScopes();

    for (const path of [WIKI_PAGE_PATH, ...USER_PAGE_PATHS]) {
      // biome-ignore lint/performance/noAwaitInLoops: a few sequential reads
      expect(await findGrantByPath(path)).toEqual({
        grant: PageGrant.GRANT_PUBLIC,
        grantedUsers: [],
      });
    }
  });
});
