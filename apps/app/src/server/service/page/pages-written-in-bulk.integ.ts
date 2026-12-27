import { GroupType, type IUserHasId, PageGrant } from '@growi/core';
import type { HydratedDocument } from 'mongoose';
import mongoose from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import { PageActionOnGroupDelete } from '~/interfaces/user-group';
import type Crowi from '~/server/crowi';
import type { PagesWrittenInBulkEvent } from '~/server/events/page';
import type { PageDocument, PageModel } from '~/server/models/page';
import UserGroup from '~/server/models/user-group';
import { configManager } from '~/server/service/config-manager';
import PageService from '~/server/service/page';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const BASE = `/pages-written-in-bulk-integ-${WORKER_ID}`;
const USERNAME = `pagesWrittenInBulkInteg${WORKER_ID}`;
const GROUP_NAME_PREFIX = `pages-written-in-bulk-integ-${WORKER_ID}`;

describe('PageService pagesWrittenInBulk event', () => {
  let crowi: Crowi;
  // crowi.pageService is typed as the narrow IPageService; the tests call concrete methods.
  let pageService: PageService;
  let Page: PageModel;
  let user: HydratedDocument<IUserHasId>;
  let rootId: mongoose.Types.ObjectId;

  const received: PagesWrittenInBulkEvent[] = [];
  const onPagesWrittenInBulk = (event: PagesWrittenInBulkEvent): void => {
    received.push(event);
  };

  const sortedIds = (event: PagesWrittenInBulkEvent | undefined): string[] =>
    event != null && 'pageIds' in event ? [...event.pageIds].sort() : [];

  const createPage = (
    path: string,
    overrides: Partial<PageDocument> = {},
  ): Promise<HydratedDocument<PageDocument>> =>
    Page.create({
      path,
      parent: rootId,
      grant: PageGrant.GRANT_PUBLIC,
      creator: user._id,
      lastUpdateUser: user._id,
      ...overrides,
    });

  beforeAll(async () => {
    crowi = await getInstance();
    if (!(crowi.pageService instanceof PageService)) {
      throw new Error(
        'crowi.pageService is expected to be the concrete PageService',
      );
    }
    pageService = crowi.pageService;
    await configManager.updateConfig('app:isV5Compatible', true);
    Page = mongoose.model<PageDocument, PageModel>('Page');
    const root =
      (await Page.findOne({ path: '/' })) ??
      (await Page.create({ path: '/', grant: PageGrant.GRANT_PUBLIC }));
    rootId = root._id;
    user = await crowi.models.User.create({
      name: USERNAME,
      username: USERNAME,
      email: `${USERNAME}@example.com`,
    });
    crowi.events.page.on('pagesWrittenInBulk', onPagesWrittenInBulk);
  }, 60_000);

  beforeEach(() => {
    received.length = 0;
  });

  afterAll(async () => {
    crowi.events.page.off('pagesWrittenInBulk', onPagesWrittenInBulk);
    await Page.deleteMany({ path: new RegExp(`^(/trash)?${BASE}`) });
    await UserGroup.deleteMany({ name: new RegExp(`^${GROUP_NAME_PREFIX}`) });
    await crowi.models.User.deleteMany({ _id: user._id });
    await configManager.updateConfigs(
      { 'app:isV5Compatible': undefined },
      { removeIfUndefined: true },
    );
  });

  it('is emitted with the ids of the descendants whose grant was changed, and not with a page the operator may not change', async () => {
    const otherGroup = await UserGroup.create({
      name: `${GROUP_NAME_PREFIX}-grant-other`,
    });
    const a = await createPage(`${BASE}/grant/a`, {
      grant: PageGrant.GRANT_OWNER,
      grantedUsers: [user._id],
    });
    const b = await createPage(`${BASE}/grant/b`, {
      grant: PageGrant.GRANT_OWNER,
      grantedUsers: [user._id],
    });
    // The operator does not belong to this group, so the change is rejected.
    const rejected = await createPage(`${BASE}/grant/rejected`, {
      grant: PageGrant.GRANT_USER_GROUP,
      grantedGroups: [{ item: otherGroup._id, type: GroupType.userGroup }],
    });

    await pageService.updateChildPagesGrant(
      [a, b, rejected],
      PageGrant.GRANT_PUBLIC,
      user,
      [],
      [],
    );

    expect(received).toHaveLength(1);
    expect(sortedIds(received[0])).toEqual(
      [a._id.toString(), b._id.toString()].sort(),
    );
    expect((await Page.findById(a._id))?.grant).toBe(PageGrant.GRANT_PUBLIC);
    expect((await Page.findById(rejected._id))?.grant).toBe(
      PageGrant.GRANT_USER_GROUP,
    );
  });

  describe.each([
    { action: PageActionOnGroupDelete.publicize, name: 'publicize' },
    { action: PageActionOnGroupDelete.transfer, name: 'transfer' },
  ])('when a group is deleted ($name)', ({ action, name }) => {
    it('is emitted with the ids of the pages that were rewritten', async () => {
      const group = await UserGroup.create({
        name: `${GROUP_NAME_PREFIX}-${name}`,
      });
      const target = await UserGroup.create({
        name: `${GROUP_NAME_PREFIX}-${name}-target`,
      });
      const grantedGroups = [{ item: group._id, type: GroupType.userGroup }];
      const a = await createPage(`${BASE}/group-${name}/a`, {
        grant: PageGrant.GRANT_USER_GROUP,
        grantedGroups,
      });
      const b = await createPage(`${BASE}/group-${name}/b`, {
        grant: PageGrant.GRANT_USER_GROUP,
        grantedGroups,
      });

      await crowi.pageService.handlePrivatePagesForGroupsToDelete(
        [group],
        action,
        { item: target._id, type: GroupType.userGroup },
        user,
      );

      expect(received).toHaveLength(1);
      expect(sortedIds(received[0])).toEqual(
        [a._id.toString(), b._id.toString()].sort(),
      );
    });
  });

  describe.each([
    { name: 'v5', isV5Compatible: true },
    { name: 'v4', isV5Compatible: false },
  ])('when a subtree is restored ($name)', ({ name, isV5Compatible }) => {
    it('is emitted with the restored root path after the descendants are restored', async () => {
      await configManager.updateConfig('app:isV5Compatible', isV5Compatible);
      try {
        const trashRoot = `/trash${BASE}/restore-${name}`;
        const restoredRoot = `${BASE}/restore-${name}`;
        const root = await createPage(trashRoot, {
          parent: null,
          status: Page.STATUS_DELETED,
          descendantCount: 1,
        });
        // Trashed descendants are off the page tree (parent: null), as deleteDescendants leaves them.
        await createPage(`${trashRoot}/child`, {
          parent: null,
          status: Page.STATUS_DELETED,
        });

        await crowi.pageService.revertDeletedPage(root, user, {}, true, {
          ip: '127.0.0.1',
          endpoint: '/pages-written-in-bulk-integ',
        });

        // The recursive restore runs detached after revertDeletedPage returns.
        await vi.waitFor(async () => {
          expect(received).toContainEqual({ subtreePath: restoredRoot });
          const child = await Page.findOne({ path: `${restoredRoot}/child` });
          expect(child?.status).toBe(Page.STATUS_PUBLISHED);
        });
      } finally {
        await configManager.updateConfig('app:isV5Compatible', true);
      }
    });
  });

  it('does not fail the operation when a listener throws', async () => {
    const throwing = (): never => {
      throw new Error('listener failure');
    };
    crowi.events.page.on('pagesWrittenInBulk', throwing);
    try {
      const a = await createPage(`${BASE}/listener-error/a`);
      await expect(
        pageService.updateChildPagesGrant(
          [a],
          PageGrant.GRANT_PUBLIC,
          user,
          [],
          [],
        ),
      ).resolves.toBeUndefined();
      // The event was emitted and the operation still succeeded.
      expect(received).toHaveLength(1);
    } finally {
      crowi.events.page.off('pagesWrittenInBulk', throwing);
    }
  });
});
