/**
 * The small writes on a page (like, bookmark, subscribe, grant, publish /
 * unpublish) and the share link issue / list, on a user page while
 * security:disableUserPages is toggled.
 *
 * The real page, bookmarks and share-links routers run against the real Page
 * model, Prisma and config. Only accessTokenParser / login-required /
 * add-activity are stubbed and the requester is injected as `req.user`, the way
 * the sibling route tests do. The requester owns the public user page, so only
 * the setting can hide it; the baseline is another user's owner-only page
 * outside /user.
 */

import {
  type IUserHasId,
  PageGrant,
  SubscriptionStatusType,
} from '@growi/core';
import { ConfigSource } from '@growi/core/dist/interfaces';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose, { type HydratedDocument, Types } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import Subscription from '~/server/models/subscription';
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
vi.mock('~/server/middlewares/add-activity', () => ({
  generateAddActivityMiddleware: () => addTestActivity,
}));

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const OWNER_NAME = `page-actions-user-pages-owner-${WORKER_ID}`;
const OTHER_NAME = `page-actions-user-pages-other-${WORKER_ID}`;
const USER_PAGE_PATH = `/user/${OWNER_NAME}/memo`;
const FORBIDDEN_PATH = `/page-actions-user-pages-${WORKER_ID}/owner-only`;

interface Target {
  readonly pageId: string;
  readonly path: string;
}

interface PageAction {
  readonly label: string;
  /** Puts both targets into the state the action would change. */
  readonly arrange?: (target: Target) => Promise<void>;
  readonly send: (target: Target) => request.Test;
  /** What the action writes; must be unchanged when the action is refused. */
  readonly stateOf: (target: Target) => Promise<unknown>;
  /** How the route answers for a page the requester cannot view. */
  readonly refusal: { readonly status: number; readonly bodyContains: string };
}

describe('page actions and share links on a user page with security:disableUserPages', () => {
  let crowi: Crowi;
  let app: express.Application;
  let Page: PageModel;
  let owner: HydratedDocument<IUserHasId>;
  let other: HydratedDocument<IUserHasId>;
  let userPage: Target;
  let forbiddenPage: Target;
  let userPageShareLinkId: string;
  let disableUserPagesInDbBefore: boolean | undefined;

  const grantOf = (
    grant: PageGrant,
    creator: HydratedDocument<IUserHasId>,
  ) => ({
    grant,
    grantedUsers: grant === PageGrant.GRANT_OWNER ? [creator._id] : [],
  });

  const seedPage = async (
    path: string,
    grant: PageGrant,
    creator: HydratedDocument<IUserHasId>,
  ): Promise<Target> => {
    const revisionId = new Types.ObjectId();
    const page = await Page.create({
      path,
      ...grantOf(grant, creator),
      creator: creator._id,
      lastUpdateUser: creator._id,
      revision: revisionId,
    });
    const pageId = String(page._id);
    await prisma.revisions.create({
      data: {
        id: revisionId.toString(),
        pageId,
        body: 'body',
        format: 'markdown',
        authorId: String(creator._id),
      },
    });
    return { pageId, path };
  };

  // Error messages may name the requested page id; mask it so two answers can
  // be compared as a whole.
  const masked = (res: request.Response, target: Target) => ({
    status: res.status,
    body: JSON.parse(
      JSON.stringify(res.body).replaceAll(target.pageId, '<id>'),
    ),
  });

  const pageDocOf = async (target: Target) => {
    const page = await Page.findById(target.pageId).lean();
    if (page == null) {
      throw new Error(`fixture page ${target.path} is gone`);
    }
    return page;
  };

  const bookmarkOf = (target: Target) =>
    prisma.bookmarks.findByPageIdAndUserId(target.pageId, owner._id);

  const setWip = async (target: Target, wip: boolean) => {
    await Page.updateOne(
      { _id: target.pageId },
      wip ? { $set: { wip: true } } : { $unset: { wip: 1 } },
    );
  };

  const PAGE_ACTIONS: ReadonlyArray<PageAction> = [
    {
      label: 'liking it (PUT /page/likes)',
      refusal: { status: 400, bodyContains: 'is not found or forbidden' },
      arrange: async (target) => {
        await Page.updateOne({ _id: target.pageId }, { $set: { liker: [] } });
      },
      send: (target) =>
        request(app)
          .put('/_api/v3/page/likes')
          .send({ pageId: target.pageId, bool: true }),
      stateOf: async (target) =>
        (await pageDocOf(target)).liker.map((id) => String(id)),
    },
    {
      label: 'bookmarking it (PUT /bookmarks, bool: true)',
      refusal: { status: 400, bodyContains: 'is not found or forbidden' },
      arrange: async (target) => {
        await prisma.bookmarks.deleteMany({
          where: { pageId: target.pageId },
        });
      },
      send: (target) =>
        request(app)
          .put('/_api/v3/bookmarks')
          .send({ pageId: target.pageId, bool: true }),
      stateOf: async (target) => (await bookmarkOf(target)) != null,
    },
    {
      label: 'removing its bookmark (PUT /bookmarks, bool: false)',
      refusal: { status: 400, bodyContains: 'is not found or forbidden' },
      arrange: async (target) => {
        await prisma.bookmarks.deleteMany({
          where: { pageId: target.pageId },
        });
        await prisma.bookmarks.create({
          data: { pageId: target.pageId, userId: String(owner._id) },
        });
      },
      send: (target) =>
        request(app)
          .put('/_api/v3/bookmarks')
          .send({ pageId: target.pageId, bool: false }),
      stateOf: async (target) => (await bookmarkOf(target)) != null,
    },
    {
      label: 'subscribing to it (PUT /page/subscribe)',
      refusal: { status: 404, bodyContains: 'notfound_or_forbidden' },
      arrange: async (target) => {
        await Subscription.deleteMany({
          targetModel: 'Page',
          target: target.pageId,
        });
      },
      send: (target) =>
        request(app).put('/_api/v3/page/subscribe').send({
          pageId: target.pageId,
          status: SubscriptionStatusType.SUBSCRIBE,
        }),
      stateOf: async (target) =>
        (
          await Subscription.findByUserIdAndTargetId(
            owner._id,
            new Types.ObjectId(target.pageId),
          )
        )?.status ?? null,
    },
    {
      label: 'changing its grant (PUT /page/:pageId/grant)',
      refusal: { status: 400, bodyContains: 'page_unreachable_or_empty' },
      send: (target) =>
        request(app)
          .put(`/_api/v3/page/${target.pageId}/grant`)
          .send({ grant: PageGrant.GRANT_OWNER, userRelatedGrantedGroups: [] }),
      stateOf: async (target) => {
        const { grant, grantedUsers } = await pageDocOf(target);
        return { grant, grantedUsers: grantedUsers.map((id) => String(id)) };
      },
    },
    {
      label: 'publishing it (PUT /page/:pageId/publish)',
      refusal: { status: 400, bodyContains: 'page_unreachable_or_empty' },
      arrange: (target) => setWip(target, true),
      send: (target) =>
        request(app).put(`/_api/v3/page/${target.pageId}/publish`),
      stateOf: async (target) => (await pageDocOf(target)).wip ?? false,
    },
    {
      label: 'unpublishing it (PUT /page/:pageId/unpublish)',
      refusal: { status: 400, bodyContains: 'page_unreachable_or_empty' },
      arrange: (target) => setWip(target, false),
      send: (target) =>
        request(app).put(`/_api/v3/page/${target.pageId}/unpublish`),
      stateOf: async (target) => (await pageDocOf(target)).wip ?? false,
    },
    {
      label: 'issuing a share link for it (POST /share-links)',
      refusal: { status: 400, bodyContains: 'Page is not found or forbidden' },
      send: (target) =>
        request(app)
          .post('/_api/v3/share-links')
          .send({ relatedPage: target.pageId, description: 'issued' }),
      stateOf: (target) =>
        prisma.sharelinks.count({ where: { relatedPageId: target.pageId } }),
    },
  ];

  const setUserPagesDisabled = (value: boolean) =>
    crowi.configManager.updateConfigs({ 'security:disableUserPages': value });

  const removeFixtures = async (): Promise<void> => {
    const pages = await Page.find(
      { path: { $in: [USER_PAGE_PATH, FORBIDDEN_PATH] } },
      { _id: 1 },
    );
    const pageIds = pages.map((page) => String(page._id));
    await prisma.sharelinks.deleteMany({
      where: { relatedPageId: { in: pageIds } },
    });
    await prisma.bookmarks.deleteMany({ where: { pageId: { in: pageIds } } });
    await prisma.revisions.deleteMany({ where: { pageId: { in: pageIds } } });
    await Subscription.deleteMany({ target: { $in: pageIds } });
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

    userPage = await seedPage(USER_PAGE_PATH, PageGrant.GRANT_PUBLIC, owner);
    forbiddenPage = await seedPage(
      FORBIDDEN_PATH,
      PageGrant.GRANT_OWNER,
      other,
    );
    userPageShareLinkId = (
      await prisma.sharelinks.create({
        data: { relatedPageId: userPage.pageId, description: 'seeded' },
      })
    ).id;

    vi.spyOn(crowi.events.activity, 'emit').mockReturnValue(true);

    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);

    app = express();
    app.use(express.json());
    app.use(
      (req: Request & { user?: IUserHasId; crowi?: Crowi }, res, next) => {
        Object.assign(res, responseHelpers.response);
        req.user = owner;
        req.crowi = crowi;
        next();
      },
    );

    const { setup: setupPageRouter } = await import('./page');
    const { setup: setupBookmarksRouter } = await import('./bookmarks');
    const { setup: setupShareLinksRouter } = await import('./share-links');
    app.use('/_api/v3/page', setupPageRouter(crowi));
    app.use('/_api/v3/bookmarks', setupBookmarksRouter(crowi));
    app.use('/_api/v3/share-links', setupShareLinksRouter(crowi));
  });

  // The grant change rewrites the grant of the page it is sent for; put both
  // pages back to how they were seeded so no test depends on the order.
  beforeEach(async () => {
    await Page.updateOne(
      { _id: userPage.pageId },
      { $set: grantOf(PageGrant.GRANT_PUBLIC, owner) },
    );
    await Page.updateOne(
      { _id: forbiddenPage.pageId },
      { $set: grantOf(PageGrant.GRANT_OWNER, other) },
    );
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

  describe.each(PAGE_ACTIONS)('$label', ({
    arrange,
    send,
    stateOf,
    refusal,
  }) => {
    beforeEach(async () => {
      await arrange?.(userPage);
      await arrange?.(forbiddenPage);
    });

    it('answers the owner of the user page as it answers a page they cannot view, and writes nothing, while the setting is on', async () => {
      await setUserPagesDisabled(true);
      const userPageStateBefore = await stateOf(userPage);

      const userPageAnswer = masked(await send(userPage), userPage);
      const forbiddenAnswer = masked(await send(forbiddenPage), forbiddenPage);

      expect(forbiddenAnswer.status).toBe(refusal.status);
      expect(JSON.stringify(forbiddenAnswer.body)).toContain(
        refusal.bodyContains,
      );
      expect(userPageAnswer).toEqual(forbiddenAnswer);
      expect(JSON.stringify(userPageAnswer)).not.toContain(USER_PAGE_PATH);
      expect(await stateOf(userPage)).toEqual(userPageStateBefore);
    });
  });

  describe.each(PAGE_ACTIONS)('$label', ({ arrange, send, stateOf }) => {
    beforeEach(async () => {
      await arrange?.(userPage);
    });

    it('is carried out on the user page again once the setting is turned back off', async () => {
      await setUserPagesDisabled(true);
      await setUserPagesDisabled(false);
      const userPageStateBefore = await stateOf(userPage);

      const res = await send(userPage);

      expect(res.status).toBeLessThan(300);
      expect(await stateOf(userPage)).not.toEqual(userPageStateBefore);
    });
  });

  const listShareLinks = (target: Target) =>
    request(app)
      .get('/_api/v3/share-links')
      .query({ relatedPage: target.pageId });

  it('answers listing the share links of the user page as it answers a page the owner cannot view while the setting is on', async () => {
    await setUserPagesDisabled(true);

    const userPageAnswer = masked(await listShareLinks(userPage), userPage);
    const forbiddenAnswer = masked(
      await listShareLinks(forbiddenPage),
      forbiddenPage,
    );

    expect(forbiddenAnswer.status).toBeGreaterThanOrEqual(400);
    expect(userPageAnswer).toEqual(forbiddenAnswer);
    expect(JSON.stringify(userPageAnswer)).not.toContain(userPageShareLinkId);
  });

  it('lists the share link of the user page once the setting is turned back off', async () => {
    await setUserPagesDisabled(true);
    await setUserPagesDisabled(false);

    const res = await listShareLinks(userPage);

    expect(res.body.shareLinksResult).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: userPageShareLinkId }),
      ]),
    );
  });

  describe('a subscription to the user page', () => {
    const subscriptionStatus = async () =>
      (
        await Subscription.findByUserIdAndTargetId(
          owner._id,
          new Types.ObjectId(userPage.pageId),
        )
      )?.status;

    beforeEach(async () => {
      await Subscription.deleteMany({ target: userPage.pageId });
      await Subscription.subscribeByPageId(
        new Types.ObjectId(owner._id),
        new Types.ObjectId(userPage.pageId),
        SubscriptionStatusType.SUBSCRIBE,
      );
    });

    it('can be cancelled while the setting is on', async () => {
      await setUserPagesDisabled(true);

      const res = await request(app).put('/_api/v3/page/subscribe').send({
        pageId: userPage.pageId,
        status: SubscriptionStatusType.UNSUBSCRIBE,
      });

      expect(res.status).toBe(200);
      expect(await subscriptionStatus()).toBe(
        SubscriptionStatusType.UNSUBSCRIBE,
      );
    });
  });
});
