import { type IUserHasId, PageGrant } from '@growi/core';
import { escapeStringForMongoRegex } from '@growi/core/dist/utils';
import { convertToNewAffiliationPath } from '@growi/core/dist/utils/page-path-utils';
import mongoose, { type HydratedDocument, Types } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import PageOperation from '~/server/models/page-operation';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

// Exclusive: duplicating `/` copies every page in the database, so this file
// needs a database whose page tree holds only its own fixtures.

const OWNER = 'duplicateRootWithUserPagesOwner';
const DEST = '/duplicate-root-copy';

const WIKI_SOURCES = ['/wiki', '/wiki/a', '/users'];
const USER_PAGE_SOURCES = [`/user/${OWNER}`, `/user/${OWNER}/memo`];

const copyPathOf = (sourcePath: string): string =>
  convertToNewAffiliationPath('/', DEST, sourcePath);

describe('Duplicating / with its descendants under security:disableUserPages', () => {
  let crowi: Crowi;
  let Page: PageModel;
  let owner: HydratedDocument<IUserHasId>;

  const createPageWithRevision = async (
    path: string,
    parent: Types.ObjectId,
  ): Promise<HydratedDocument<PageDocument>> => {
    const pageId = new Types.ObjectId().toHexString();
    const revisionId = new Types.ObjectId().toHexString();
    await prisma.revisions.createMany({
      data: [
        { id: revisionId, pageId, body: `body of ${path}`, format: 'markdown' },
      ],
    });
    return Page.create({
      _id: pageId,
      path,
      parent,
      grant: PageGrant.GRANT_PUBLIC,
      revision: revisionId,
    });
  };

  const clearPagesBelowRoot = async (): Promise<void> => {
    await Page.deleteMany({ path: { $ne: '/' } });
    await PageOperation.deleteMany({});
  };

  // `/wiki`, `/wiki/a`, `/users`, `/user` (empty), `/user/<owner>`, `/user/<owner>/memo`
  const seedTree = async (): Promise<HydratedDocument<PageDocument>> => {
    const root =
      (await Page.findOne({ path: '/' })) ??
      (await Page.create({ path: '/', grant: PageGrant.GRANT_PUBLIC }));
    const wiki = await createPageWithRevision('/wiki', root._id);
    await createPageWithRevision('/wiki/a', wiki._id);
    await createPageWithRevision('/users', root._id);
    const userTop = await Page.create({
      path: '/user',
      parent: root._id,
      isEmpty: true,
      grant: PageGrant.GRANT_PUBLIC,
    });
    const home = await createPageWithRevision(`/user/${OWNER}`, userTop._id);
    await createPageWithRevision(`/user/${OWNER}/memo`, home._id);
    await crowi.pageService.updateDescendantCountOfSelfAndDescendants('/');
    return Page.findOne({ path: '/' }).orFail();
  };

  const duplicateRootRecursively = async (): Promise<void> => {
    const root = await seedTree();
    await crowi.pageService.duplicate(root, DEST, owner, true, false);
    // The descendants are copied after duplicate() returns.
    await vi.waitFor(async () => {
      expect(await PageOperation.exists({ toPath: DEST })).toBeNull();
    });
  };

  const findCopiedPaths = async (): Promise<string[]> => {
    const copies = await Page.find({
      path: { $regex: `^${escapeStringForMongoRegex(DEST)}` },
      isEmpty: false,
    }).lean();
    return copies.map((page) => page.path).sort();
  };

  beforeAll(async () => {
    crowi = await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    await mongoose.model('User').deleteMany({ username: OWNER });
    owner = await mongoose.model<IUserHasId>('User').create({
      name: OWNER,
      username: OWNER,
      email: `${OWNER}@example.com`,
      status: 2,
    });
  });

  beforeEach(async () => {
    await clearPagesBelowRoot();
  });

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await clearPagesBelowRoot();
    await mongoose.model('User').deleteMany({ _id: owner._id });
  });

  test('copies the pages other than user pages, and no user page, while the setting is on', async () => {
    await configManager.updateConfigs({ 'security:disableUserPages': true });

    await duplicateRootRecursively();

    expect(await findCopiedPaths()).toEqual(
      [DEST, ...WIKI_SOURCES.map(copyPathOf)].sort(),
    );
  });

  test('copies the user pages too while the setting is off', async () => {
    await configManager.updateConfigs({ 'security:disableUserPages': false });

    await duplicateRootRecursively();

    expect(await findCopiedPaths()).toEqual(
      [
        DEST,
        ...WIKI_SOURCES.map(copyPathOf),
        ...USER_PAGE_SOURCES.map(copyPathOf),
      ].sort(),
    );
  });
});
