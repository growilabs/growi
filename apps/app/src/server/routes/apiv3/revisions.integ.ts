/**
 * Regression tests for GET /revisions/:id and GET /revisions/list — the
 * access check must be scoped to the page whose revisions are actually
 * returned, not only to whatever the `pageId` query param matches.
 *
 * Real MongoDB (Page/User) + real Prisma (revisions) + the real route
 * handler exported from ./revisions. Only accessTokenParser / login-required
 * are stubbed to a passthrough (auth is not what this test verifies); the
 * real Page.isAccessiblePageByViewer and the real handler logic run
 * unmodified, mirroring the attachment-add-activity.integ.ts precedent.
 */

import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import type { ApiV3Response } from './interfaces/apiv3-response';

const passthrough = (_req: Request, _res: Response, next: NextFunction) =>
  next();

vi.mock('~/server/middlewares/access-token-parser', () => ({
  accessTokenParser: () => passthrough,
}));
vi.mock('~/server/middlewares/login-required', () => ({
  default: () => passthrough,
}));

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const ACCESSIBLE_PATH = `/revisions-integ-accessible-${WORKER_ID}`;
const PRIVATE_PATH = `/revisions-integ-private-${WORKER_ID}`;
const LATER_ACCESSIBLE_PATH = `/revisions-integ-later-accessible-${WORKER_ID}`;
const ALL_PATHS = [ACCESSIBLE_PATH, PRIVATE_PATH, LATER_ACCESSIBLE_PATH];
const MOUNT_PATH = '/revisions';

interface AuthorizedRequest extends Request {
  user?: IUserHasId;
}

const buildApp = async (
  crowi: Crowi,
  getCurrentUser: () => IUserHasId | undefined,
): Promise<express.Application> => {
  const { setup } = await import('./revisions');
  const router = setup(crowi);

  const app = express();
  app.use(express.json());
  app.use((req: AuthorizedRequest, res: Response & ApiV3Response, next) => {
    const currentUser = getCurrentUser();
    if (currentUser != null) {
      req.user = currentUser;
    }
    // biome-ignore lint/suspicious/noExplicitAny: test helper shim
    res.apiv3 = (data: any) => res.json({ ok: true, data });
    // biome-ignore lint/suspicious/noExplicitAny: test helper shim
    res.apiv3Err = (err: any, code = 400) =>
      res.status(code).json({ ok: false, error: String(err) });
    next();
  });
  app.use(MOUNT_PATH, router);
  return app;
};

describe('GET /revisions — returned revisions must belong to the access-checked page', () => {
  let crowi: Crowi;
  let app: express.Application;
  let testUser: IUserHasId;
  let otherUser: IUserHasId;

  let accessiblePageId: string;
  let accessibleRevisionId: string;
  let privatePageId: string;
  let privateRevisionId: string;
  let laterAccessiblePageId: string;

  function getRevision(
    revisionId: string,
    pageId: string,
    user: IUserHasId | undefined,
  ) {
    currentUser = user;
    return request(app).get(`${MOUNT_PATH}/${revisionId}`).query({ pageId });
  }

  function listRevisions(
    pageId: string | string[],
    user: IUserHasId | undefined,
  ) {
    currentUser = user;
    return request(app).get(`${MOUNT_PATH}/list`).query({ pageId });
  }

  let currentUser: IUserHasId | undefined;

  beforeAll(async () => {
    crowi = await getInstance();
    const { Page, User } = crowi.models;

    await Page.deleteMany({ path: { $in: ALL_PATHS } });

    testUser = await User.create({
      name: 'Revisions Integ User',
      username: `revisions-integ-user-${WORKER_ID}`,
      email: `revisions-integ-user-${WORKER_ID}@example.com`,
    });
    otherUser = await User.create({
      name: 'Revisions Integ Other User',
      username: `revisions-integ-other-${WORKER_ID}`,
      email: `revisions-integ-other-${WORKER_ID}@example.com`,
    });

    const accessiblePage = await Page.create({
      path: ACCESSIBLE_PATH,
      grant: PageGrant.GRANT_PUBLIC,
      creator: testUser._id,
      lastUpdateUser: testUser._id,
    });
    const privatePage = await Page.create({
      path: PRIVATE_PATH,
      grant: PageGrant.GRANT_OWNER,
      grantedUsers: [otherUser._id],
      creator: otherUser._id,
      lastUpdateUser: otherUser._id,
    });
    // Created after the private page so that an unsorted findOne over both
    // ids tends to yield the private one (natural order, not guaranteed),
    // which is what made the pre-fix leak observable.
    const laterAccessiblePage = await Page.create({
      path: LATER_ACCESSIBLE_PATH,
      grant: PageGrant.GRANT_PUBLIC,
      creator: testUser._id,
      lastUpdateUser: testUser._id,
    });
    accessiblePageId = String(accessiblePage._id);
    laterAccessiblePageId = String(laterAccessiblePage._id);
    privatePageId = String(privatePage._id);

    const accessibleRevision = await prisma.revisions.create({
      data: {
        pageId: accessiblePageId,
        body: 'ACCESSIBLE-PAGE-BODY',
        format: 'markdown',
        authorId: String(testUser._id),
      },
    });
    const privateRevision = await prisma.revisions.create({
      data: {
        pageId: privatePageId,
        body: 'PRIVATE-PAGE-BODY-MUST-NOT-LEAK',
        format: 'markdown',
        authorId: String(otherUser._id),
      },
    });
    accessibleRevisionId = accessibleRevision.id;
    privateRevisionId = privateRevision.id;

    app = await buildApp(crowi, () => currentUser);
  }, 60_000);

  afterAll(async () => {
    await prisma.revisions.deleteMany({
      where: { pageId: { in: [accessiblePageId, privatePageId] } },
    });
    await crowi.models.Page.deleteMany({ path: { $in: ALL_PATHS } });
    await crowi.models.User.deleteMany({
      _id: { $in: [testUser._id, otherUser._id] },
    });
  }, 30_000);

  it('rejects a revisionId that belongs to a different page than the checked pageId', async () => {
    // testUser can view accessiblePageId, but pairs it with a revisionId
    // that actually belongs to the private page — the crossover this bug
    // report described.
    const res = await getRevision(
      privateRevisionId,
      accessiblePageId,
      testUser,
    );

    expect(res.status).toBe(403);
    expect(res.body.ok).toBe(false);
    // Whatever the response is, it must not contain the private body.
    expect(JSON.stringify(res.body)).not.toContain(
      'PRIVATE-PAGE-BODY-MUST-NOT-LEAK',
    );
  });

  it('returns the revision when pageId and revisionId genuinely match and are accessible', async () => {
    const res = await getRevision(
      accessibleRevisionId,
      accessiblePageId,
      testUser,
    );

    expect(res.status).toBe(200);
    expect(res.body.data.revision.body).toBe('ACCESSIBLE-PAGE-BODY');
  });

  it('rejects when the checked pageId itself is not accessible to the viewer, even with a matching revisionId', async () => {
    const res = await getRevision(privateRevisionId, privatePageId, testUser);

    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).not.toContain(
      'PRIVATE-PAGE-BODY-MUST-NOT-LEAK',
    );
  });

  describe('GET /revisions/list', () => {
    it('rejects multiple pageId values instead of listing a page other than the access-checked one', async () => {
      const res = await listRevisions(
        [laterAccessiblePageId, privatePageId],
        testUser,
      );

      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).not.toContain(
        'PRIVATE-PAGE-BODY-MUST-NOT-LEAK',
      );
    });

    it('lists the revisions of an accessible page', async () => {
      const res = await listRevisions(accessiblePageId, testUser);

      expect(res.status).toBe(200);
      expect(res.body.data.revisions.map((r) => r.body)).toEqual([
        'ACCESSIBLE-PAGE-BODY',
      ]);
    });

    it('rejects a page the viewer cannot access', async () => {
      const res = await listRevisions(privatePageId, testUser);

      expect(res.status).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain(
        'PRIVATE-PAGE-BODY-MUST-NOT-LEAK',
      );
    });
  });
});

describe('GET /revisions — user pages while security:disableUserPages is on', () => {
  const USER_PAGE_PATH = `/user/revisions-integ-${WORKER_ID}/memo`;
  const USER_PAGE_BODY = `USER-PAGE-BODY-${WORKER_ID}`;
  const USERS_TOP_BODY = `USERS-TOP-BODY-${WORKER_ID}`;

  let crowi: Crowi;
  let app: express.Application;
  let viewer: IUserHasId;

  let userPageId: string;
  let userPageRevisionId: string;
  let usersTopPageId: string;
  let usersTopRevisionId: string;
  let usersTopCreatedHere = false;
  let usersTopOriginal: { isEmpty: boolean; grant: number } | undefined;
  let userPageShareLinkId: string;
  let usersTopShareLinkId: string;

  type Target = { pageId: string; revisionId: string; shareLinkId?: string };

  const getList = ({ pageId, shareLinkId }: Target) =>
    request(app)
      .get(`${MOUNT_PATH}/list`)
      .query({ pageId, ...(shareLinkId != null ? { shareLinkId } : {}) });

  const getById = ({ pageId, revisionId, shareLinkId }: Target) =>
    request(app)
      .get(`${MOUNT_PATH}/${revisionId}`)
      .query({ pageId, ...(shareLinkId != null ? { shareLinkId } : {}) });

  const userPage = (): Target => ({
    pageId: userPageId,
    revisionId: userPageRevisionId,
  });
  const usersTop = (): Target => ({
    pageId: usersTopPageId,
    revisionId: usersTopRevisionId,
  });
  const userPageViaShareLink = (): Target => ({
    ...userPage(),
    shareLinkId: userPageShareLinkId,
  });
  const usersTopViaShareLink = (): Target => ({
    ...usersTop(),
    shareLinkId: usersTopShareLinkId,
  });

  const setUserPagesDisabled = (value: boolean) =>
    configManager.updateConfigs({ 'security:disableUserPages': value });

  beforeAll(async () => {
    crowi = await getInstance();
    const { Page, User } = crowi.models;

    const username = `revisions-integ-user-pages-${WORKER_ID}`;
    await User.deleteMany({ username });
    viewer = await User.create({
      name: 'Revisions Integ User Pages Viewer',
      username,
      email: `${username}@example.com`,
    });

    await Page.deleteMany({ path: USER_PAGE_PATH });
    const page = await Page.create({
      path: USER_PAGE_PATH,
      grant: PageGrant.GRANT_PUBLIC,
      creator: viewer._id,
      lastUpdateUser: viewer._id,
    });
    userPageId = String(page._id);

    // `/user` may already exist in this worker's database, often as an empty
    // parent another file left behind. Reuse it, made readable until afterAll.
    const existingTop = await Page.findOne({ path: '/user' });
    if (existingTop != null) {
      usersTopPageId = String(existingTop._id);
      usersTopOriginal = {
        isEmpty: existingTop.isEmpty,
        grant: existingTop.grant,
      };
      await Page.updateOne(
        { _id: existingTop._id },
        { $set: { isEmpty: false, grant: PageGrant.GRANT_PUBLIC } },
      );
    } else {
      const top = await Page.create({
        path: '/user',
        grant: PageGrant.GRANT_PUBLIC,
        creator: viewer._id,
        lastUpdateUser: viewer._id,
      });
      usersTopPageId = String(top._id);
      usersTopCreatedHere = true;
    }

    const [userPageRevision, usersTopRevision] = await Promise.all([
      prisma.revisions.create({
        data: {
          pageId: userPageId,
          body: USER_PAGE_BODY,
          format: 'markdown',
          authorId: String(viewer._id),
        },
      }),
      prisma.revisions.create({
        data: {
          pageId: usersTopPageId,
          body: USERS_TOP_BODY,
          format: 'markdown',
          authorId: String(viewer._id),
        },
      }),
    ]);
    userPageRevisionId = userPageRevision.id;
    usersTopRevisionId = usersTopRevision.id;

    const [userPageShareLink, usersTopShareLink] = await Promise.all([
      prisma.sharelinks.create({ data: { relatedPageId: userPageId } }),
      prisma.sharelinks.create({ data: { relatedPageId: usersTopPageId } }),
    ]);
    userPageShareLinkId = userPageShareLink.id;
    usersTopShareLinkId = usersTopShareLink.id;

    app = await buildApp(crowi, () => viewer);
  }, 60_000);

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await prisma.sharelinks.deleteMany({
      where: { id: { in: [userPageShareLinkId, usersTopShareLinkId] } },
    });
    await prisma.revisions.deleteMany({
      where: { id: { in: [userPageRevisionId, usersTopRevisionId] } },
    });
    const ownPageIds = usersTopCreatedHere
      ? [userPageId, usersTopPageId]
      : [userPageId];
    await crowi.models.Page.deleteMany({ _id: { $in: ownPageIds } });
    if (usersTopOriginal != null) {
      await crowi.models.Page.updateOne(
        { _id: usersTopPageId },
        { $set: usersTopOriginal },
      );
    }
    await crowi.models.User.deleteMany({ _id: viewer._id });
  }, 30_000);

  describe.each([
    ['a page under /user', userPage, USER_PAGE_BODY],
    ['/user itself', usersTop, USERS_TOP_BODY],
    [
      'a page under /user via its share link',
      userPageViaShareLink,
      USER_PAGE_BODY,
    ],
    ['/user itself via its share link', usersTopViaShareLink, USERS_TOP_BODY],
  ])('%s', (_label, target, body) => {
    it('is refused like a page the viewer cannot access while the setting is on', async () => {
      await setUserPagesDisabled(true);
      const missing: Target = {
        pageId: new mongoose.Types.ObjectId().toString(),
        revisionId: target().revisionId,
      };

      const [listRes, listResForMissing, byIdRes, byIdResForMissing] =
        await Promise.all([
          getList(target()),
          getList(missing),
          getById(target()),
          getById(missing),
        ]);

      expect(listRes.status).toBe(403);
      expect(listRes.body).toEqual(listResForMissing.body);
      expect(byIdRes.status).toBe(403);
      expect(byIdRes.body).toEqual(byIdResForMissing.body);
      expect(JSON.stringify([listRes.body, byIdRes.body])).not.toContain(body);
    });

    it('still returns its revisions while the setting is off', async () => {
      await setUserPagesDisabled(false);

      const listRes = await getList(target());
      const byIdRes = await getById(target());

      expect(listRes.status).toBe(200);
      expect(
        listRes.body.data.revisions.map((r: { body: string }) => r.body),
      ).toContain(body);
      expect(byIdRes.status).toBe(200);
      expect(byIdRes.body.data.revision.body).toBe(body);
    });
  });
});
