import { PageGrant } from '@growi/core';
import mongoose from 'mongoose';
import { mock } from 'vitest-mock-extended';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import { configManager } from '~/server/service/config-manager';
import { findPageAndMetaDataByViewer } from '~/server/service/page/find-page-and-meta-data-by-viewer';
import { prisma } from '~/utils/prisma';

import type { ApiV3Response } from '../interfaces/apiv3-response';
import { respondWithSinglePage } from './respond-with-single-page';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const OWNER_NAME = `respond-single-owner-${WORKER_ID}`;
const USER_PAGE_PATH = `/user/${OWNER_NAME}/memo`;
const OTHER_PAGE_PATH = `/users/${OWNER_NAME}/memo`;

describe('GET /page response for user pages while security:disableUserPages is toggled', () => {
  let crowi: Crowi;
  let userPageId: string;
  let otherPageId: string;
  let ownerId: string;

  const seedPage = async (path: string): Promise<string> => {
    const Page = mongoose.model<PageDocument, PageModel>('Page');
    const page = await Page.create({
      path,
      grant: PageGrant.GRANT_PUBLIC,
      creator: ownerId,
      lastUpdateUser: ownerId,
    });
    const revision = await prisma.revisions.create({
      data: {
        pageId: String(page._id),
        body: `BODY-${path}`,
        format: 'markdown',
        authorId: ownerId,
      },
    });
    await Page.updateOne(
      { _id: page._id },
      { $set: { revision: revision.id } },
    );
    return String(page._id);
  };

  const respond = async (pageId: string) => {
    const res = mock<ApiV3Response>();
    await respondWithSinglePage(
      res,
      await findPageAndMetaDataByViewer(
        crowi.pageService,
        crowi.pageGrantService,
        {
          pageId,
          path: null,
        },
      ),
    );
    return res;
  };

  beforeAll(async () => {
    crowi = await getInstance();
    const User = mongoose.model('User');
    const Page = mongoose.model<PageDocument, PageModel>('Page');

    await User.deleteMany({ username: OWNER_NAME });
    const owner = await User.create({
      name: OWNER_NAME,
      username: OWNER_NAME,
      email: `${OWNER_NAME}@example.com`,
    });
    ownerId = String(owner._id);
    await Page.deleteMany({ path: { $in: [USER_PAGE_PATH, OTHER_PAGE_PATH] } });

    userPageId = await seedPage(USER_PAGE_PATH);
    otherPageId = await seedPage(OTHER_PAGE_PATH);
  }, 60_000);

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    const Page = mongoose.model<PageDocument, PageModel>('Page');
    const ids = [userPageId, otherPageId];
    await prisma.revisions.deleteMany({ where: { pageId: { in: ids } } });
    await Page.deleteMany({ _id: { $in: ids } });
    await mongoose.model('User').deleteMany({ _id: ownerId });
  }, 30_000);

  it('responds 403 page-is-forbidden for a user page while the setting is on', async () => {
    await configManager.updateConfigs({ 'security:disableUserPages': true });

    const res = await respond(userPageId);

    expect(res.apiv3Err).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Page is forbidden',
        code: 'page-is-forbidden',
      }),
      403,
    );
    expect(res.apiv3).not.toHaveBeenCalled();
  });

  it('responds with the user page while the setting is off', async () => {
    await configManager.updateConfigs({ 'security:disableUserPages': false });

    const res = await respond(userPageId);

    expect(res.apiv3Err).not.toHaveBeenCalled();
    expect(res.apiv3).toHaveBeenCalledWith(
      expect.objectContaining({
        page: expect.objectContaining({ path: USER_PAGE_PATH }),
      }),
    );
  });

  it('responds with a page outside /user while the setting is on', async () => {
    await configManager.updateConfigs({ 'security:disableUserPages': true });

    const res = await respond(otherPageId);

    expect(res.apiv3Err).not.toHaveBeenCalled();
    expect(res.apiv3).toHaveBeenCalledWith(
      expect.objectContaining({
        page: expect.objectContaining({ path: OTHER_PAGE_PATH }),
      }),
    );
  });
});
