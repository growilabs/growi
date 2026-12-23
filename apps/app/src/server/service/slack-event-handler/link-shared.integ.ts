import { PageGrant } from '@growi/core';
import mongoose from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type { PageDocument, PageModel } from '~/server/models/page';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import { LinkSharedEventHandler } from './link-shared';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const SITE_URL = 'http://link-shared.example.com';
const USER_PAGE = `/user/link-shared-${WORKER_ID}/memo`;
const PUBLIC_PAGE = `/link-shared-${WORKER_ID}/public`;
const LINK_ONLY_PAGE = `/link-shared-${WORKER_ID}/link-only`;

describe('LinkSharedEventHandler.generateUnfurlsObject', () => {
  let handler: LinkSharedEventHandler;
  let Page: PageModel;
  const idByPath = new Map<string, string>();

  const unfurl = (pathname: string) =>
    handler.generateUnfurlsObject([
      { url: `${SITE_URL}${pathname}`, domain: 'link-shared.example.com' },
    ]);

  beforeAll(async () => {
    handler = new LinkSharedEventHandler(await getInstance());
    Page = mongoose.model<PageDocument, PageModel>('Page');

    const seed = async (path: string, grant: PageGrant): Promise<void> => {
      const page = await Page.create({ path, grant });
      const pageId = String(page._id);
      const revision = await prisma.revisions.create({
        data: { pageId, body: `body of ${path}`, format: 'markdown' },
      });
      await Page.updateOne(
        { _id: page._id },
        { $set: { revision: revision.id } },
      );
      idByPath.set(path, pageId);
    };
    await seed(USER_PAGE, PageGrant.GRANT_PUBLIC);
    await seed(PUBLIC_PAGE, PageGrant.GRANT_PUBLIC);
    await seed(LINK_ONLY_PAGE, PageGrant.GRANT_RESTRICTED);
  });

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    const pageIds = [...idByPath.values()];
    await prisma.revisions.deleteMany({ where: { pageId: { in: pageIds } } });
    await Page.deleteMany({ _id: { $in: pageIds } });
  });

  describe.each([
    ['path', (path: string) => path],
    ['permalink', (path: string) => `/${idByPath.get(path)}`],
  ])('for a link by %s', (_label, linkTo) => {
    it('carries the body of a public page, user pages included, while user pages are enabled', async () => {
      expect(await unfurl(linkTo(USER_PAGE))).toEqual([
        expect.objectContaining({
          isPublic: true,
          pageBody: `body of ${USER_PAGE}`,
        }),
      ]);
    });

    it('treats a user page like a page that is not public while user pages are disabled', async () => {
      await configManager.updateConfigs({ 'security:disableUserPages': true });

      const [hidden] = await unfurl(linkTo(USER_PAGE));
      const [notPublic] = await unfurl(linkTo(LINK_ONLY_PAGE));

      expect(notPublic).toMatchObject({ isPublic: false });
      expect(hidden).toMatchObject({ isPublic: false });
      expect(Object.keys(hidden)).toEqual(Object.keys(notPublic));
      expect(await unfurl(linkTo(PUBLIC_PAGE))).toEqual([
        expect.objectContaining({ isPublic: true }),
      ]);
    });
  });
});
