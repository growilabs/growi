/**
 * The routes of @growi/remark-attachment-refs against the real Page model.
 *
 * The answer names the attachments of a page, so it must follow who may view
 * the page, not which pages the list policy shows in page lists.
 */

import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import attachmentRefs from '@growi/remark-attachment-refs/dist/server';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import { AttachmentType } from '~/server/interfaces/attachment';
import type { PageDocument, PageModel } from '~/server/models/page';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const MOUNT_PATH = '/_api/attachment-refs';
const ENDPOINT = `${MOUNT_PATH}/refs`;
const ROOT = `/attachment-refs-${WORKER_ID}`;
const VIEWER_NAME = `attachment-refs-viewer-${WORKER_ID}`;
const OTHER_NAME = `attachment-refs-other-${WORKER_ID}`;

const PUBLIC_PATH = `${ROOT}/public`;
const LINK_ONLY_PATH = `${ROOT}/link-only`;
const DUPLICATED_PATH = `${ROOT}/duplicated`;
const OTHERS_PRIVATE_PATH = `${ROOT}/others-private`;
const OWN_PRIVATE_PATH = `${ROOT}/own-private`;
const TRASHED_PATH = `/trash${ROOT}/trashed`;
// Outside ROOT, so the listing of ROOT stays as it is.
const DEPTH_PATH = `/attachment-refs-depth-${WORKER_ID}`;
const USER_PAGE_PATH = `/user/${OTHER_NAME}/memo`;

describe('/_api/attachment-refs', () => {
  let app: express.Application;
  let Page: PageModel;
  let viewer: IUserHasId;
  let requester: IUserHasId | undefined;
  const pageIds: string[] = [];

  const seed = async (
    path: string,
    fileName: string,
    fields: Record<string, unknown> = {},
  ): Promise<void> => {
    const page = await Page.create({
      path,
      grant: PageGrant.GRANT_PUBLIC,
      ...fields,
    });
    pageIds.push(String(page._id));
    await prisma.attachments.create({
      data: {
        pageId: String(page._id),
        creatorId: String(viewer._id),
        fileName: `${new mongoose.Types.ObjectId().toHexString()}.png`,
        fileFormat: 'image/png',
        fileSize: 1,
        originalName: fileName,
        attachmentType: AttachmentType.WIKI_PAGE,
      },
    });
  };

  const namesFor = async (query: Record<string, string>): Promise<string[]> => {
    const res = await request(app).get(ENDPOINT).query(query);
    expect(res.status).toBe(200);
    return res.body.attachments
      .map((a: { originalName: string }) => a.originalName)
      .sort();
  };

  beforeAll(async () => {
    const crowi = await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    const User = mongoose.model<IUserHasId>('User');

    const [viewerDoc, otherDoc] = await User.create(
      [VIEWER_NAME, OTHER_NAME].map((name) => ({
        name,
        username: name,
        email: `${name}@example.com`,
      })),
    );
    viewer = viewerDoc;

    await seed(PUBLIC_PATH, 'public.png');
    await seed(LINK_ONLY_PATH, 'link-only.png', {
      grant: PageGrant.GRANT_RESTRICTED,
    });
    await seed(DUPLICATED_PATH, 'duplicated-link-only.png', {
      grant: PageGrant.GRANT_RESTRICTED,
    });
    await seed(DUPLICATED_PATH, 'duplicated-public.png');
    await seed(OTHERS_PRIVATE_PATH, 'others-private.png', {
      grant: PageGrant.GRANT_OWNER,
      grantedUsers: [otherDoc._id],
    });
    await seed(OWN_PRIVATE_PATH, 'own-private.png', {
      grant: PageGrant.GRANT_OWNER,
      grantedUsers: [viewer._id],
    });
    await seed(TRASHED_PATH, 'trashed.png', {
      grant: PageGrant.GRANT_RESTRICTED,
      status: 'deleted',
    });
    await seed(USER_PAGE_PATH, 'user-page.png');
    await seed(DEPTH_PATH, 'depth-top.png');
    await seed(`${DEPTH_PATH}/child`, 'depth-child.png');

    app = express();
    app.use(express.json());
    attachmentRefs(
      {
        prisma,
        accessTokenParser: crowi.accessTokenParser,
        loginRequiredFactory:
          () => (req: Request, _res: Response, next: NextFunction) => {
            Object.assign(req, { user: requester });
            next();
          },
      },
      app,
    );
  });

  beforeEach(() => {
    requester = viewer;
  });

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await prisma.attachments.deleteMany({ where: { pageId: { in: pageIds } } });
    await Page.deleteMany({ _id: { $in: pageIds } });
    await mongoose
      .model('User')
      .deleteMany({ username: { $in: [VIEWER_NAME, OTHER_NAME] } });
  });

  describe('with pagePath', () => {
    it.each([
      ['a public page', PUBLIC_PATH, ['public.png']],
      [
        'a page open to anyone with the link',
        LINK_ONLY_PATH,
        ['link-only.png'],
      ],
      ["the viewer's own private page", OWN_PRIVATE_PATH, ['own-private.png']],
      ["another user's private page", OTHERS_PRIVATE_PATH, []],
      [
        'a path shared by a public page and a link-only page',
        DUPLICATED_PATH,
        ['duplicated-public.png'],
      ],
    ])('answers for %s', async (_label, pagePath, expected) => {
      expect(await namesFor({ pagePath })).toEqual(expected);
    });

    it('answers a guest for a page open to anyone with the link', async () => {
      requester = undefined;
      expect(await namesFor({ pagePath: LINK_ONLY_PATH })).toEqual([
        'link-only.png',
      ]);
    });

    it('answers nothing for a user page only while user pages are disabled', async () => {
      expect(await namesFor({ pagePath: USER_PAGE_PATH })).toEqual([
        'user-page.png',
      ]);
      await configManager.updateConfigs({ 'security:disableUserPages': true });
      expect(await namesFor({ pagePath: USER_PAGE_PATH })).toEqual([]);
    });
  });

  describe('with prefix', () => {
    it('leaves out the pages below it that the viewer cannot find', async () => {
      expect(await namesFor({ prefix: ROOT })).toEqual([
        'duplicated-public.png',
        'own-private.png',
        'public.png',
      ]);
    });

    it.each([
      LINK_ONLY_PATH,
      `${LINK_ONLY_PATH}/`,
    ])('includes the named page %s when it is open to anyone with the link', async (prefix) => {
      expect(await namesFor({ prefix })).toEqual(['link-only.png']);
    });

    it('leaves out the named page when the depth covers only the pages below it', async () => {
      expect(await namesFor({ prefix: DEPTH_PATH })).toEqual([
        'depth-child.png',
        'depth-top.png',
      ]);
      expect(
        await namesFor({
          prefix: `${DEPTH_PATH}/`,
          options: JSON.stringify({ depth: '1' }),
        }),
      ).toEqual(['depth-child.png']);
    });

    it('leaves out a trashed page', async () => {
      expect(await namesFor({ prefix: TRASHED_PATH })).toEqual([]);
    });
  });

  it.each([
    ['/refs', 'pagePath'],
    ['/refs', 'prefix'],
    ['/ref', 'pagePath'],
  ])('refuses at %s a %s that is not a string', async (route, param) => {
    const res = await request(app)
      .get(`${MOUNT_PATH}${route}`)
      .query(`${param}[$ne]=x`);
    expect(res.status).toBe(400);
  });
});
