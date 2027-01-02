import type { GetServerSidePropsContext } from 'next';
import type { IUser } from '@growi/core';
import { PageGrant } from '@growi/core';
import mongoose, { type HydratedDocument, type Model } from 'mongoose';
import { mockDeep } from 'vitest-mock-extended';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

type PageDataProps = typeof import('./page-data-props');

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const OWNER_NAME = `share-ssr-owner-${WORKER_ID}`;
const USER_PAGE_PATH = `/user/${OWNER_NAME}/memo`;
const OTHER_PAGE_PATH = `/users/${OWNER_NAME}/memo`;

const createContext = (
  crowi: Crowi,
  linkId: string,
): GetServerSidePropsContext => {
  const context = mockDeep<GetServerSidePropsContext>();
  context.params = { path: [linkId] };
  Object.assign(context.req, { crowi });
  return context;
};

describe('getPageDataForInitial of the shared page', () => {
  let crowi: Crowi;
  let getPageDataForInitial: PageDataProps['getPageDataForInitial'];
  let Page: PageModel;
  let User: Model<IUser>;
  let owner: HydratedDocument<IUser>;
  let userPageLinkId: string;
  let otherPageLinkId: string;
  const pageIds: string[] = [];
  const orphanedLinkIds: string[] = [];

  const seedSharedPage = async (path: string): Promise<string> => {
    const page = await Page.create({
      path,
      grant: PageGrant.GRANT_PUBLIC,
      creator: owner._id,
      lastUpdateUser: owner._id,
    });
    const pageId = String(page._id);
    pageIds.push(pageId);
    const revision = await prisma.revisions.create({
      data: {
        pageId,
        body: `BODY-${path}`,
        format: 'markdown',
        authorId: String(owner._id),
      },
    });
    await Page.updateOne(
      { _id: page._id },
      { $set: { revision: revision.id } },
    );
    const shareLink = await prisma.sharelinks.create({
      data: { relatedPageId: pageId },
    });
    return shareLink.id;
  };

  beforeAll(async () => {
    crowi = await getInstance();
    // Next.js bundles the pages apart from the Express server, so module-level
    // singletons (e.g. configManager) are other, never-initialized instances there.
    vi.resetModules();
    ({ getPageDataForInitial } = await import('./page-data-props'));

    Page = mongoose.model<PageDocument, PageModel>('Page');
    User = mongoose.model<IUser>('User');

    await User.deleteMany({ username: OWNER_NAME });
    owner = await User.create({
      name: OWNER_NAME,
      username: OWNER_NAME,
      email: `${OWNER_NAME}@example.com`,
    });
    await Page.deleteMany({ path: { $in: [USER_PAGE_PATH, OTHER_PAGE_PATH] } });

    userPageLinkId = await seedSharedPage(USER_PAGE_PATH);
    otherPageLinkId = await seedSharedPage(OTHER_PAGE_PATH);
  }, 60_000);

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await prisma.sharelinks.deleteMany({
      where: {
        OR: [
          { relatedPageId: { in: pageIds } },
          { id: { in: orphanedLinkIds } },
        ],
      },
    });
    await prisma.revisions.deleteMany({ where: { pageId: { in: pageIds } } });
    await Page.deleteMany({ _id: { $in: pageIds } });
    await User.deleteMany({ _id: owner._id });
  }, 30_000);

  const propsOf = async (linkId: string) => {
    const result = await getPageDataForInitial(createContext(crowi, linkId));
    if (!('props' in result)) {
      throw new Error('expected props');
    }
    return result.props;
  };

  it('returns the forbidden props for a user page share link while the setting is on', async () => {
    await configManager.updateConfigs({ 'security:disableUserPages': true });

    const props = await propsOf(userPageLinkId);

    expect(props).toMatchObject({
      isNotFound: true,
      pageWithMeta: {
        data: null,
        meta: { isNotFound: true, isForbidden: true },
      },
      shareLink: undefined,
    });
  });

  it('shows a share link to a page outside /user as before while the setting is on', async () => {
    await configManager.updateConfigs({ 'security:disableUserPages': true });

    const props = await propsOf(otherPageLinkId);

    expect(props).toMatchObject({ isNotFound: false, isExpired: false });
    expect(props.pageWithMeta.data?.path).toBe(OTHER_PAGE_PATH);
  });

  it('shows a user page share link as before while the setting is off', async () => {
    await configManager.updateConfigs({ 'security:disableUserPages': false });

    const props = await propsOf(userPageLinkId);

    expect(props).toMatchObject({ isNotFound: false, isExpired: false });
    expect(props.pageWithMeta.data?.path).toBe(USER_PAGE_PATH);
  });

  it('returns the not found props, not forbidden, for an unknown share link', async () => {
    await configManager.updateConfigs({ 'security:disableUserPages': true });

    const props = await propsOf(String(new mongoose.Types.ObjectId()));

    expect(props).toMatchObject({
      isNotFound: true,
      pageWithMeta: {
        data: null,
        meta: { isNotFound: true, isForbidden: false },
      },
    });
  });

  it('returns the not found props, not forbidden, when the related page of the share link is gone', async () => {
    await configManager.updateConfigs({ 'security:disableUserPages': true });
    const orphanedLink = await prisma.sharelinks.create({
      data: { relatedPageId: String(new mongoose.Types.ObjectId()) },
    });
    orphanedLinkIds.push(orphanedLink.id);

    const props = await propsOf(orphanedLink.id);

    expect(props).toMatchObject({
      isNotFound: true,
      pageWithMeta: {
        data: null,
        meta: { isNotFound: true, isForbidden: false },
      },
    });
  });
});
