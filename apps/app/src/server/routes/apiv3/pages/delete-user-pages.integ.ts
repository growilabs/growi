/**
 * Deleting a user page while security:disableUserPages is on: the bulk route
 * (POST /_api/v3/pages/delete, to the trash and completely) and the single-page
 * route (POST /_api/pages.remove, to the trash and completely).
 *
 * The real routers, the viewer-filtered lookups, the page service and the
 * config run against the Crowi/Mongo test instance. Only accessTokenParser /
 * login-required / add-activity are stubbed and the requester is injected as
 * `req.user`. The requester owns the public, non-empty user page below their
 * home, so only the setting can refuse the deletion; the baseline is another
 * user's owner-only page outside /user.
 */

import { type IUserHasId, PageGrant } from '@growi/core';
import { ConfigSource } from '@growi/core/dist/interfaces';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose, { type HydratedDocument, Types } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { prisma } from '~/utils/prisma';

const passthrough = (_req: Request, _res: Response, next: NextFunction) =>
  next();

const addTestActivity = (_req: Request, res: Response, next: NextFunction) => {
  res.locals.activity = { _id: new Types.ObjectId().toString() };
  next();
};

vi.mock('~/server/middlewares/access-token-parser', () => ({
  accessTokenParser: () => passthrough,
}));
vi.mock('~/server/middlewares/login-required', () => ({
  default: () => passthrough,
}));
vi.mock('~/server/middlewares/admin-required', () => ({
  default: () => passthrough,
}));
vi.mock('~/server/middlewares/add-activity', () => ({
  generateAddActivityMiddleware: () => addTestActivity,
}));

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const OWNER_NAME = `delete-user-pages-owner-${WORKER_ID}`;
const OTHER_NAME = `delete-user-pages-other-${WORKER_ID}`;
const USER_PAGE_PATHS = [
  `/user/${OWNER_NAME}/memo`,
  `/user/${OWNER_NAME}/notes`,
];
const FORBIDDEN_PATHS = [
  `/delete-user-pages-${WORKER_ID}/owner-only`,
  `/delete-user-pages-${WORKER_ID}/owner-only-2`,
];

interface Target {
  readonly pageId: string;
  readonly revisionId: string;
  readonly path: string;
}

interface PageState {
  readonly path: string | undefined;
  readonly status: string | undefined;
}

interface Deletion {
  readonly label: string;
  readonly send: (target: Target) => request.Test;
  /** The answer that accepts deleting the target. */
  readonly accepted: (target: Target) => unknown;
  /** The page once the deletion has finished. */
  readonly deletedState: (target: Target) => PageState;
}

describe('deleting a user page while security:disableUserPages is on', () => {
  let crowi: Crowi;
  let app: express.Application;
  let Page: PageModel;
  let owner: HydratedDocument<IUserHasId>;
  let other: HydratedDocument<IUserHasId>;
  let userPages: Target[];
  let forbiddenPages: Target[];
  let disableUserPagesInDbBefore: boolean | undefined;

  const seedPage = async (
    path: string,
    grant: PageGrant,
    creator: HydratedDocument<IUserHasId>,
  ): Promise<Target> => {
    const revisionId = new Types.ObjectId().toString();
    const page = await Page.create({
      path,
      grant,
      grantedUsers: grant === PageGrant.GRANT_OWNER ? [creator._id] : [],
      creator: creator._id,
      lastUpdateUser: creator._id,
      revision: revisionId,
    });
    const pageId = String(page._id);
    await prisma.revisions.create({
      data: {
        id: revisionId,
        pageId,
        body: 'body',
        format: 'markdown',
        authorId: String(creator._id),
      },
    });
    return { pageId, revisionId, path };
  };

  // Error messages may name the requested page id; mask it so two answers can
  // be compared as a whole.
  const masked = (res: request.Response, targets: readonly Target[]) => ({
    status: res.status,
    body: JSON.parse(
      targets.reduce(
        (json, target) => json.replaceAll(target.pageId, '<id>'),
        JSON.stringify(res.body),
      ),
    ),
  });

  const pathAndStatusOf = async (target: Target): Promise<PageState> => {
    const page = await Page.findById(target.pageId).lean();
    return { path: page?.path, status: page?.status };
  };

  const deleteInBulk = (
    targets: readonly Target[],
    options: { isCompletely?: boolean } = {},
  ) =>
    request(app)
      .post('/_api/v3/pages/delete')
      .send({
        pageIdToRevisionIdMap: Object.fromEntries(
          targets.map((target) => [target.pageId, target.revisionId]),
        ),
        ...options,
      });

  const removeOne = (target: Target, options: { completely?: boolean } = {}) =>
    request(app)
      .post('/_api/pages.remove')
      .send({
        page_id: target.pageId,
        revision_id: target.revisionId,
        ...options,
      });

  const movedToTrash = (target: Target): PageState => ({
    path: `/trash${target.path}`,
    status: 'deleted',
  });
  const gone = (): PageState => ({ path: undefined, status: undefined });

  const acceptedInBulk = (target: Target) =>
    expect.objectContaining({
      status: 200,
      body: expect.objectContaining({ paths: [target.path] }),
    });
  const acceptedOne = () =>
    expect.objectContaining({
      status: 200,
      body: expect.objectContaining({ ok: true }),
    });

  const DELETIONS: ReadonlyArray<Deletion> = [
    {
      label: 'to the trash (POST /_api/v3/pages/delete)',
      send: (target) => deleteInBulk([target]),
      accepted: acceptedInBulk,
      deletedState: movedToTrash,
    },
    {
      label: 'completely (POST /_api/v3/pages/delete, isCompletely)',
      send: (target) => deleteInBulk([target], { isCompletely: true }),
      accepted: acceptedInBulk,
      deletedState: gone,
    },
    {
      label: 'to the trash (POST /_api/pages.remove)',
      send: (target) => removeOne(target),
      accepted: acceptedOne,
      deletedState: movedToTrash,
    },
    {
      label: 'completely (POST /_api/pages.remove, completely)',
      send: (target) => removeOne(target, { completely: true }),
      accepted: acceptedOne,
      deletedState: gone,
    },
  ];

  const allFixturePaths = () =>
    [...USER_PAGE_PATHS, ...FORBIDDEN_PATHS].flatMap((path) => [
      path,
      `/trash${path}`,
    ]);

  const removeFixtures = async (): Promise<void> => {
    const pageIds = (
      await Page.find({ path: { $in: allFixturePaths() } }, { _id: 1 })
    ).map((page) => String(page._id));
    await prisma.revisions.deleteMany({ where: { pageId: { in: pageIds } } });
    await Page.deleteMany({ _id: { $in: pageIds } });
  };

  beforeAll(async () => {
    crowi = await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    const User = mongoose.model<IUserHasId>('User');

    disableUserPagesInDbBefore = crowi.configManager.getConfig(
      'security:disableUserPages',
      ConfigSource.db,
    );

    await removeFixtures();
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

    vi.spyOn(crowi.events.activity, 'emit').mockReturnValue(true);

    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);

    app = express();
    app.use(express.json());
    app.use((req: Request & { user?: IUserHasId }, res, next) => {
      Object.assign(res, responseHelpers.response);
      req.user = owner;
      next();
    });

    const { setup: setupPagesRouter } = await import('./index');
    app.use('/_api/v3/pages', setupPagesRouter(crowi));
    const { setup: setupPageActions } = await import('../../page');
    app.post('/_api/pages.remove', setupPageActions(crowi, app).api.remove);
  });

  // Fresh pages for every test, so one deletion cannot change what the next
  // test finds.
  beforeEach(async () => {
    await removeFixtures();
    userPages = await Promise.all(
      USER_PAGE_PATHS.map((path) =>
        seedPage(path, PageGrant.GRANT_PUBLIC, owner),
      ),
    );
    forbiddenPages = await Promise.all(
      FORBIDDEN_PATHS.map((path) =>
        seedPage(path, PageGrant.GRANT_OWNER, other),
      ),
    );
    await crowi.configManager.updateConfigs({
      'security:disableUserPages': true,
    });
  });

  afterEach(async () => {
    await crowi.configManager.updateConfigs(
      { 'security:disableUserPages': disableUserPagesInDbBefore },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    try {
      await removeFixtures();
      await mongoose
        .model('User')
        .deleteMany({ _id: { $in: [owner._id, other._id] } });
    } finally {
      vi.restoreAllMocks();
    }
  });

  describe.each(DELETIONS)('$label', ({ send }) => {
    it('answers as for a page the owner cannot view and leaves the user page in place', async () => {
      const [userPage] = userPages;
      const [forbiddenPage] = forbiddenPages;
      const userPageAnswer = masked(await send(userPage), [userPage]);
      const forbiddenAnswer = masked(await send(forbiddenPage), [
        forbiddenPage,
      ]);

      expect(JSON.stringify(forbiddenAnswer.body)).toContain(
        'notfound_or_forbidden',
      );
      expect(userPageAnswer).toEqual(forbiddenAnswer);
      expect(JSON.stringify(userPageAnswer)).not.toContain(userPage.path);
      expect(await pathAndStatusOf(userPage)).toEqual({
        path: userPage.path,
        status: 'published',
      });
    });
  });

  describe.each(DELETIONS)('$label', ({ send, accepted, deletedState }) => {
    it('deletes the user page again once the setting is turned back off', async () => {
      const [userPage] = userPages;
      await crowi.configManager.updateConfigs({
        'security:disableUserPages': false,
      });

      const res = await send(userPage);

      expect({ status: res.status, body: res.body }).toEqual(
        accepted(userPage),
      );
      // The bulk route answers before the deletion has finished.
      await vi.waitFor(async () => {
        expect(await pathAndStatusOf(userPage)).toEqual(deletedState(userPage));
      });
    });
  });

  it('answers a bulk deletion of user pages only as one of pages the owner cannot view', async () => {
    const userPageAnswer = masked(await deleteInBulk(userPages), userPages);
    const forbiddenAnswer = masked(
      await deleteInBulk(forbiddenPages),
      forbiddenPages,
    );

    expect(forbiddenAnswer.status).toBe(404);
    expect(userPageAnswer).toEqual(forbiddenAnswer);
    expect(await Promise.all(userPages.map(pathAndStatusOf))).toEqual(
      userPages.map(({ path }) => ({ path, status: 'published' })),
    );
  });
});
