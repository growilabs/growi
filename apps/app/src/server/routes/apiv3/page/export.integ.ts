/**
 * Integration test — GET /page/export/:pageId must answer 404 for both "no
 * such page" and "the page exists but the requester may not read it": the
 * two must be indistinguishable to the caller (see
 * apps/app/.claude/rules/page-write-action-403-404.md). The route used to
 * split them into 403 (forbidden) vs 404 (not found) via an explicit
 * existence probe.
 *
 * A user page hidden by security:disableUserPages must get the same answer.
 * A full export runs only to show that the same user page is exported again
 * once the setting is off.
 */

import { type IUserHasId, PageGrant } from '@growi/core';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose, { type HydratedDocument, Types } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument } from '~/server/models/page';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { configManager } from '~/server/service/config-manager';
import instanciateExportService, {
  exportService,
} from '~/server/service/export';
import { prisma } from '~/utils/prisma';

type AuthenticatedRequest = Request & {
  user?: HydratedDocument<IUserHasId>;
};

const passthroughMiddleware = (
  _req: Request,
  _res: Response,
  next: NextFunction,
) => next();

vi.mock('~/server/middlewares/access-token-parser', () => ({
  accessTokenParser: () => passthroughMiddleware,
}));

vi.mock('~/server/middlewares/login-required', () => ({
  default: () => passthroughMiddleware,
}));

const FIXTURE_ROOT = '/page-export-route-integ';
const forbiddenPath = `${FIXTURE_ROOT}/forbidden`;
const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const userPagePath = `/user/page-export-route-integ-${WORKER_ID}/memo`;
const USER_PAGE_BODY = `PAGE-EXPORT-USER-PAGE-BODY-${WORKER_ID}`;

const requesterUsername = 'page-export-route-integ-requester';
const ownerUsername = 'page-export-route-integ-owner';

describe('GET /page/export/:pageId', () => {
  let app: express.Application;
  let crowi: Crowi;
  let requester: HydratedDocument<IUserHasId>;
  let owner: HydratedDocument<IUserHasId>;
  let forbiddenPage: HydratedDocument<PageDocument>;
  let userPage: HydratedDocument<PageDocument>;

  beforeAll(async () => {
    crowi = await getInstance();
    if (exportService == null) {
      instanciateExportService(crowi);
    }
    const { Page } = crowi.models;
    const User = mongoose.model<IUserHasId>('User');

    await User.deleteMany({
      username: { $in: [requesterUsername, ownerUsername] },
    });

    requester = await User.create({
      name: requesterUsername,
      username: requesterUsername,
      email: `${requesterUsername}@example.com`,
    });
    owner = await User.create({
      name: ownerUsername,
      username: ownerUsername,
      email: `${ownerUsername}@example.com`,
    });

    forbiddenPage = await Page.create({
      path: forbiddenPath,
      grant: PageGrant.GRANT_OWNER,
      grantedUsers: [owner._id],
      creator: owner._id,
      lastUpdateUser: owner._id,
    });

    // A public page under /user, owned by the requester, so only the
    // setting can hide it.
    await Page.deleteMany({ path: userPagePath });
    userPage = await Page.create({
      path: userPagePath,
      grant: PageGrant.GRANT_PUBLIC,
      creator: requester._id,
      lastUpdateUser: requester._id,
    });
    const userPageRevision = await prisma.revisions.create({
      data: {
        pageId: String(userPage._id),
        body: USER_PAGE_BODY,
        format: 'markdown',
        authorId: String(requester._id),
      },
    });
    await Page.updateOne(
      { _id: userPage._id },
      { $set: { revision: userPageRevision.id } },
    );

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

    const { setup } = await import('./index');
    app.use('/', setup(crowi));
  }, 120_000);

  afterAll(async () => {
    const { Page } = crowi.models;
    await Page.deleteMany({ _id: { $in: [forbiddenPage._id, userPage._id] } });
    await prisma.revisions.deleteMany({
      where: { pageId: String(userPage._id) },
    });
    await crowi.models.User.deleteMany({
      username: { $in: [requesterUsername, ownerUsername] },
    });
  });

  it('returns 404 when the page does not exist', async () => {
    const pageId = new Types.ObjectId();

    const response = await request(app).get(`/export/${pageId}?format=md`);

    expect(response.status).toBe(404);
    expect(response.body.errors).toEqual([
      expect.objectContaining({
        code: 'notfound_or_forbidden',
        message: `Page '${pageId}' is not found or forbidden`,
      }),
    ]);
  });

  it('returns 404 (not 403) when the page exists but the requester may not read it', async () => {
    const response = await request(app).get(
      `/export/${forbiddenPage._id}?format=md`,
    );

    // Same status as the "page does not exist" case above — a requester
    // without read access must not be able to tell a forbidden page apart
    // from a missing one. See apps/app/.claude/rules/page-write-action-403-404.md.
    expect(response.status).toBe(404);
    expect(response.body.errors).toEqual([
      expect.objectContaining({
        code: 'notfound_or_forbidden',
        message: `Page '${forbiddenPage._id}' is not found or forbidden`,
      }),
    ]);
  });

  describe('a user page while security:disableUserPages is toggled', () => {
    // The error message names the requested id; mask it so the two answers
    // can be compared as a whole.
    const exportAnswerFor = async (pageId: unknown) => {
      const response = await request(app).get(`/export/${pageId}?format=md`);
      return {
        status: response.status,
        body: JSON.parse(
          JSON.stringify(response.body).replaceAll(String(pageId), '<id>'),
        ),
        text: response.text,
      };
    };

    afterEach(async () => {
      await configManager.updateConfigs(
        { 'security:disableUserPages': undefined },
        { removeIfUndefined: true },
      );
    });

    it('answers its own owner exactly as it answers a page the requester may not read, while the setting is on', async () => {
      await configManager.updateConfigs({ 'security:disableUserPages': true });

      const userPageAnswer = await exportAnswerFor(userPage._id);
      const forbiddenAnswer = await exportAnswerFor(forbiddenPage._id);

      expect(userPageAnswer.status).toBe(404);
      expect(userPageAnswer.status).toBe(forbiddenAnswer.status);
      expect(userPageAnswer.body).toEqual(forbiddenAnswer.body);
      expect(userPageAnswer.text).not.toContain(USER_PAGE_BODY);
    });

    it('exports its body again once the setting is turned back off', async () => {
      await configManager.updateConfigs({ 'security:disableUserPages': true });
      await configManager.updateConfigs({ 'security:disableUserPages': false });

      const response = await request(app).get(
        `/export/${userPage._id}?format=md`,
      );

      expect(response.status).toBe(200);
      expect(response.text).toContain(USER_PAGE_BODY);
    });
  });
});
