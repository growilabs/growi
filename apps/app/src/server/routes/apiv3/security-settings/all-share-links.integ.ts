/**
 * GET /security-setting/all-share-links with `security:disableUserPages`.
 *
 * Real MongoDB (Page/User) + real Prisma (sharelinks) + the real route
 * handler. Only the access-token parser and the login/admin guards are
 * stubbed to a passthrough; the listing and the total run unmodified.
 */

import { PageGrant } from '@growi/core';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import type { ApiV3Response } from '../interfaces/apiv3-response';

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
const MOUNT_PATH = '/security-setting';

const OWN_PAGE_PATHS = {
  userTop: '/user',
  userHome: `/user/all-share-links-${WORKER_ID}`,
  userDescendant: `/user/all-share-links-${WORKER_ID}/memo`,
  users: `/users/all-share-links-${WORKER_ID}`,
  user2: `/user2-all-share-links-${WORKER_ID}`,
  normal: `/all-share-links-${WORKER_ID}-normal`,
} as const;

type OwnKey = keyof typeof OWN_PAGE_PATHS;

interface ListedLink {
  id: string;
  relatedPage: { path: string };
}
interface ListBody {
  data: { paginateResult: { docs: ListedLink[]; totalDocs: number } };
}

const buildApp = async (crowi: Crowi): Promise<express.Application> => {
  const { setup } = await import('./index');
  const router = setup(crowi);

  const app = express();
  app.use(express.json());
  app.use((_req, res: Response & ApiV3Response, next) => {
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

describe('GET /security-setting/all-share-links with security:disableUserPages', () => {
  let crowi: Crowi;
  let app: express.Application;

  const linkIdByKey = new Map<OwnKey, string>();
  const createdPageIds: string[] = [];
  let usersTopOriginal: { isEmpty: boolean; grant: number } | undefined;
  let usersTopId: string;

  const setUserPagesDisabled = (value: boolean) =>
    configManager.updateConfigs({ 'security:disableUserPages': value });

  // Walks every page of the listing, so links other tests left in this
  // worker's database cannot hide the ones seeded here.
  const listAll = async () => {
    const docs: ListedLink[] = [];
    let totalDocs = 0;
    for (let page = 1; ; page++) {
      const res = await request(app)
        .get(`${MOUNT_PATH}/all-share-links/`)
        .query({ page });
      expect(res.status).toBe(200);
      const body: ListBody = res.body;
      totalDocs = body.data.paginateResult.totalDocs;
      docs.push(...body.data.paginateResult.docs);
      if (
        docs.length >= totalDocs ||
        body.data.paginateResult.docs.length === 0
      ) {
        break;
      }
    }
    return { docs, totalDocs };
  };

  const ownIdsIn = (docs: readonly ListedLink[]) => {
    const own = new Set<string>(linkIdByKey.values());
    return new Set(docs.filter((d) => own.has(d.id)).map((d) => d.id));
  };

  beforeAll(async () => {
    crowi = await getInstance();
    const { Page } = crowi.models;

    const paths = Object.values(OWN_PAGE_PATHS);
    const existingTop = await Page.findOne({ path: '/user' });
    // `/user` may already exist in this worker's database, often as an empty
    // parent another file left behind. Reuse it, made readable until afterAll.
    if (existingTop != null) {
      usersTopId = String(existingTop._id);
      usersTopOriginal = {
        isEmpty: existingTop.isEmpty,
        grant: existingTop.grant,
      };
      await Page.updateOne(
        { _id: existingTop._id },
        { $set: { isEmpty: false, grant: PageGrant.GRANT_PUBLIC } },
      );
    }
    await Page.deleteMany({
      path: { $in: paths.filter((p) => p !== '/user') },
    });

    for (const key of Object.keys(OWN_PAGE_PATHS) as OwnKey[]) {
      const path = OWN_PAGE_PATHS[key];
      let pageId: string;
      if (key === 'userTop' && existingTop != null) {
        pageId = usersTopId;
      } else {
        const page = await Page.create({
          path,
          grant: PageGrant.GRANT_PUBLIC,
        });
        pageId = String(page._id);
        createdPageIds.push(pageId);
        if (key === 'userTop') {
          usersTopId = pageId;
        }
      }
      const link = await prisma.sharelinks.create({
        data: { relatedPageId: pageId },
      });
      linkIdByKey.set(key, link.id);
    }

    app = await buildApp(crowi);
  }, 60_000);

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await prisma.sharelinks.deleteMany({
      where: { id: { in: [...linkIdByKey.values()] } },
    });
    await crowi.models.Page.deleteMany({ _id: { $in: createdPageIds } });
    if (usersTopOriginal != null) {
      await crowi.models.Page.updateOne(
        { _id: usersTopId },
        { $set: usersTopOriginal },
      );
    }
  });

  it('lists every link, user pages included, while the setting is off', async () => {
    const { docs, totalDocs } = await listAll();

    expect(ownIdsIn(docs)).toEqual(new Set([...linkIdByKey.values()]));
    expect(totalDocs).toBe(docs.length);
  });

  it('drops the links to /user and the pages below it, and the total follows, while the setting is on', async () => {
    const before = await listAll();
    await setUserPagesDisabled(true);

    const after = await listAll();

    const kept = ownIdsIn(after.docs);
    expect(kept).toEqual(
      new Set(
        (['users', 'user2', 'normal'] as const).map(
          (key) => linkIdByKey.get(key) as string,
        ),
      ),
    );
    expect(after.totalDocs).toBe(after.docs.length);
    expect(before.totalDocs - after.totalDocs).toBe(3);
  });
});
