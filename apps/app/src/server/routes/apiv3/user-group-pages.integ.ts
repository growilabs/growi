/**
 * GET /user-groups/:id/pages with `security:disableUserPages`.
 *
 * Only the access-token parser and the login/admin guards are stubbed.
 */

import { GroupType, PageGrant } from '@growi/core';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import type { PageDocument, PageModel } from '~/server/models/page';
import { configManager } from '~/server/service/config-manager';

import type { ApiV3Response } from './interfaces/apiv3-response';

const passthrough = (_req: Request, _res: Response, next: NextFunction) =>
  next();

vi.mock('~/server/middlewares/access-token-parser', () => ({
  accessTokenParser: () => passthrough,
}));
vi.mock('~/server/middlewares/login-required', () => ({
  default: () => passthrough,
}));
vi.mock('~/server/middlewares/admin-required', () => ({
  default: () => passthrough,
}));

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const USER_PAGE = `/user/user-group-pages-${WORKER_ID}/memo`;
const NORMAL_PAGE = `/users/user-group-pages-${WORKER_ID}`;

describe('GET /user-groups/:id/pages', () => {
  const groupId = new mongoose.Types.ObjectId();
  let app: express.Application;
  let Page: PageModel;

  const list = async (): Promise<{ paths: string[]; total: number }> => {
    const res = await request(app)
      .get(`/user-groups/${groupId}/pages`)
      .query({ limit: 10, offset: 0 });
    expect(res.status).toBe(200);
    return {
      paths: res.body.pages.map((p: { path: string }) => p.path).sort(),
      total: res.body.total,
    };
  };

  beforeAll(async () => {
    const crowi = await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    await Page.create(
      [USER_PAGE, NORMAL_PAGE].map((path) => ({
        path,
        grant: PageGrant.GRANT_USER_GROUP,
        grantedGroups: [{ item: groupId, type: GroupType.userGroup }],
      })),
    );

    const { setup } = await import('./user-group');
    app = express();
    app.use((_req, res: Response & ApiV3Response, next) => {
      // biome-ignore lint/suspicious/noExplicitAny: test helper shim
      res.apiv3 = (data: any) => res.json(data);
      // biome-ignore lint/suspicious/noExplicitAny: test helper shim
      res.apiv3Err = (err: any, code = 400) =>
        res.status(code).json({ error: String(err) });
      next();
    });
    app.use('/user-groups', setup(crowi));
  });

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await Page.deleteMany({ path: { $in: [USER_PAGE, NORMAL_PAGE] } });
  });

  it('lists user pages while they are enabled', async () => {
    expect(await list()).toEqual({ paths: [USER_PAGE, NORMAL_PAGE], total: 2 });
  });

  it('leaves user pages out of the list and the total while they are disabled', async () => {
    await configManager.updateConfigs({ 'security:disableUserPages': true });
    expect(await list()).toEqual({ paths: [NORMAL_PAGE], total: 1 });
  });
});
