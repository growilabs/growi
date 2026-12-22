import assert from 'node:assert';
import { GroupType, type IUser } from '@growi/core';
import mongoose, { type HydratedDocument, type Model } from 'mongoose';
import type { MockInstance } from 'vitest';

import { getInstance } from '^/test/setup/crowi';
import { resumeRenameToTheEnd } from '^/test/setup/resume-rename-to-the-end';

import { PageActionStage, PageActionType } from '~/interfaces/page-operation';
import type Crowi from '~/server/crowi';
import type { PageUpdateManyEventExtras } from '~/server/events/page';
import type { PageDocument, PageModel } from '~/server/models/page';
import type { PageOperationModel } from '~/server/models/page-operation';
import UserGroup from '~/server/models/user-group';
import UserGroupRelation from '~/server/models/user-group-relation';
import { generalXssFilter } from '~/services/general-xss-filter';
import { prisma } from '~/utils/prisma';

let rootPage: PageDocument;
let dummyUser1: HydratedDocument<IUser>;
let testUser1: HydratedDocument<IUser>;
let testUser2: HydratedDocument<IUser>;
let testUser3: HydratedDocument<IUser>;
let parentTag: Awaited<ReturnType<typeof prisma.tags.findUnique>>;
let childTag: Awaited<ReturnType<typeof prisma.tags.findUnique>>;

let parentForRename1: PageDocument | null;
let parentForRename2: PageDocument | null;
let parentForRename3: PageDocument | null;
let parentForRename4: PageDocument | null;
let parentForRename5: PageDocument | null;
let parentForRename6: PageDocument | null;
let parentForRename7: PageDocument | null;
let parentForRename8: PageDocument | null;
let parentForRename9: PageDocument | null;

let irrelevantPage1: PageDocument | null;
let irrelevantPage2: PageDocument | null;

let childForRename1: PageDocument | null;
let childForRename2: PageDocument | null;
let childForRename3: PageDocument | null;

let parentForDuplicate: PageDocument | null;

let parentForDelete1: PageDocument | null;
let parentForDelete2: PageDocument | null;

let childForDelete: PageDocument | null;

let canDeleteCompletelyTestPage: PageDocument | null;
let parentForDeleteCompletely: PageDocument | null;

let parentForRevert1: PageDocument | null;
let parentForRevert2: PageDocument | null;

let childForDuplicate: PageDocument | null;
let childForDeleteCompletely: PageDocument | null;

let childForRevert: PageDocument | null;

describe('PageService', () => {
  let crowi: Crowi;
  let Page: PageModel;
  let PageOperation: PageOperationModel;
  let User: Model<IUser>;
  let generalXssFilterProcessSpy: MockInstance;

  beforeAll(async () => {
    crowi = await getInstance();
    await crowi.configManager.updateConfig('app:isV5Compatible', false);

    User = mongoose.model('User');
    Page = mongoose.model('Page') as PageModel;
    PageOperation = mongoose.model('PageOperation') as PageOperationModel;

    // Create test users if they don't exist
    const existingUser1 = await User.findOne({ username: 'someone1' });
    if (existingUser1 == null) {
      await User.insertMany([
        {
          name: 'someone1',
          username: 'someone1',
          email: 'someone1@example.com',
        },
        {
          name: 'someone2',
          username: 'someone2',
          email: 'someone2@example.com',
        },
        {
          name: 'someone3',
          username: 'someone3',
          email: 'someone3@example.com',
        },
      ]);
    }

    const foundTestUser1 = await User.findOne({ username: 'someone1' });
    const foundTestUser2 = await User.findOne({ username: 'someone2' });
    const foundTestUser3 = await User.findOne({ username: 'someone3' });
    assert(foundTestUser1 != null);
    assert(foundTestUser2 != null);
    assert(foundTestUser3 != null);
    testUser1 = foundTestUser1;
    testUser2 = foundTestUser2;
    testUser3 = foundTestUser3;

    // Create v5DummyUser1 if it doesn't exist
    const existingDummyUser1 = await User.findOne({ username: 'v5DummyUser1' });
    if (existingDummyUser1 == null) {
      await User.insertMany([
        {
          name: 'v5DummyUser1',
          username: 'v5DummyUser1',
          email: 'v5dummyuser1@example.com',
        },
      ]);
    }
    const foundDummyUser1 = await User.findOne({ username: 'v5DummyUser1' });
    assert(foundDummyUser1 != null);
    dummyUser1 = foundDummyUser1;

    const existingUserGroup1 = await UserGroup.findOne({
      name: 'userGroupForCanDeleteCompletelyTest1',
    });
    if (existingUserGroup1 == null) {
      await UserGroup.insertMany([
        {
          name: 'userGroupForCanDeleteCompletelyTest1',
          parent: null,
        },
        {
          name: 'userGroupForCanDeleteCompletelyTest2',
          parent: null,
        },
      ]);
    }
    const userGroupForCanDeleteCompletelyTest1 = await UserGroup.findOne({
      name: 'userGroupForCanDeleteCompletelyTest1',
    });
    const userGroupForCanDeleteCompletelyTest2 = await UserGroup.findOne({
      name: 'userGroupForCanDeleteCompletelyTest2',
    });

    const existingRelation = await UserGroupRelation.findOne({
      relatedGroup: userGroupForCanDeleteCompletelyTest1?._id,
      relatedUser: testUser1._id,
    });
    if (
      existingRelation == null &&
      userGroupForCanDeleteCompletelyTest1 &&
      userGroupForCanDeleteCompletelyTest2
    ) {
      await UserGroupRelation.insertMany([
        {
          relatedGroup: userGroupForCanDeleteCompletelyTest1._id,
          relatedUser: testUser1._id,
        },
        {
          relatedGroup: userGroupForCanDeleteCompletelyTest2._id,
          relatedUser: testUser2._id,
        },
        {
          relatedGroup: userGroupForCanDeleteCompletelyTest1._id,
          relatedUser: testUser3._id,
        },
        {
          relatedGroup: userGroupForCanDeleteCompletelyTest2._id,
          relatedUser: testUser3._id,
        },
      ]);
    }

    // Ensure root page exists
    const existingRootPage = await Page.findOne({ path: '/' });
    if (existingRootPage == null) {
      const rootPageId = new mongoose.Types.ObjectId();
      rootPage = await Page.create({
        _id: rootPageId,
        path: '/',
        grant: Page.GRANT_PUBLIC,
      });
    } else {
      rootPage = existingRootPage;
    }

    const existingParentForRename1 = await Page.findOne({
      path: '/parentForRename1',
    });
    if (existingParentForRename1 == null) {
      await Page.insertMany([
        {
          path: '/parentForRename1',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForRename2',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForRename3',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForRename4',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForRename5',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForRename6',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/level1/level2',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/level1/level2/child',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/level1/level2/level2',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForRename6-2021H1',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/level1-2021H1',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForRename1/child',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForRename2/child',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForRename3/child',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/canDeleteCompletelyTestPage',
          grant: Page.GRANT_USER_GROUP,
          creator: testUser2,
          grantedGroups: [
            {
              item: userGroupForCanDeleteCompletelyTest1?._id,
              type: GroupType.userGroup,
            },
            {
              item: userGroupForCanDeleteCompletelyTest2?._id,
              type: GroupType.userGroup,
            },
          ],
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForDuplicate',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
          revision: '600d395667536503354cbe91',
        },
        {
          path: '/parentForDuplicate/child',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
          revision: '600d395667536503354cbe92',
        },
        {
          path: '/parentForDelete1',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForDelete2',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForDelete/child',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForDeleteCompletely',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/parentForDeleteCompletely/child',
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/trash/parentForRevert1',
          status: Page.STATUS_DELETED,
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/trash/parentForRevert2',
          status: Page.STATUS_DELETED,
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
        {
          path: '/trash/parentForRevert/child',
          status: Page.STATUS_DELETED,
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
      ]);
    }

    parentForRename1 = await Page.findOne({ path: '/parentForRename1' });
    parentForRename2 = await Page.findOne({ path: '/parentForRename2' });
    parentForRename3 = await Page.findOne({ path: '/parentForRename3' });
    parentForRename4 = await Page.findOne({ path: '/parentForRename4' });
    parentForRename5 = await Page.findOne({ path: '/parentForRename5' });
    parentForRename6 = await Page.findOne({ path: '/parentForRename6' });
    parentForRename7 = await Page.findOne({ path: '/level1/level2' });
    parentForRename8 = await Page.findOne({ path: '/level1/level2/child' });
    parentForRename9 = await Page.findOne({ path: '/level1/level2/level2' });

    irrelevantPage1 = await Page.findOne({ path: '/parentForRename6-2021H1' });
    irrelevantPage2 = await Page.findOne({ path: '/level1-2021H1' });

    parentForDuplicate = await Page.findOne({ path: '/parentForDuplicate' });

    parentForDelete1 = await Page.findOne({ path: '/parentForDelete1' });
    parentForDelete2 = await Page.findOne({ path: '/parentForDelete2' });

    canDeleteCompletelyTestPage = await Page.findOne({
      path: '/canDeleteCompletelyTestPage',
    });
    parentForDeleteCompletely = await Page.findOne({
      path: '/parentForDeleteCompletely',
    });
    parentForRevert1 = await Page.findOne({ path: '/trash/parentForRevert1' });
    parentForRevert2 = await Page.findOne({ path: '/trash/parentForRevert2' });

    childForRename1 = await Page.findOne({ path: '/parentForRename1/child' });
    childForRename2 = await Page.findOne({ path: '/parentForRename2/child' });
    childForRename3 = await Page.findOne({ path: '/parentForRename3/child' });

    childForDuplicate = await Page.findOne({
      path: '/parentForDuplicate/child',
    });
    childForDelete = await Page.findOne({ path: '/parentForDelete/child' });
    childForDeleteCompletely = await Page.findOne({
      path: '/parentForDeleteCompletely/child',
    });
    childForRevert = await Page.findOne({
      path: '/trash/parentForRevert/child',
    });

    const existingTag = await prisma.tags.findUnique({
      where: { name: 'Parent' },
    });
    if (existingTag == null) {
      await prisma.tags.createMany({
        data: [{ name: 'Parent' }, { name: 'Child' }],
      });
    }

    parentTag = await prisma.tags.findUnique({ where: { name: 'Parent' } });
    childTag = await prisma.tags.findUnique({ where: { name: 'Child' } });

    const existingPageTagRelation = await prisma.pagetagrelations.findFirst({
      where: { relatedPageId: parentForDuplicate?._id?.toString() },
    });
    if (
      existingPageTagRelation == null &&
      parentForDuplicate &&
      childForDuplicate
    ) {
      assert(parentTag != null);
      assert(childTag != null);
      assert(parentForDuplicate._id != null);
      assert(childForDuplicate._id != null);
      await prisma.pagetagrelations.createMany({
        data: [
          {
            relatedPageId: parentForDuplicate._id.toString(),
            relatedTagId: parentTag._id,
          },
          {
            relatedPageId: childForDuplicate._id.toString(),
            relatedTagId: childTag._id,
          },
        ],
      });
    }

    const existingRevision = await prisma.revisions.findUnique({
      where: { id: '600d395667536503354cbe91' },
    });
    if (existingRevision == null && parentForDuplicate && childForDuplicate) {
      assert(parentForDuplicate._id != null);
      assert(childForDuplicate._id != null);
      await prisma.revisions.createMany({
        data: [
          {
            id: '600d395667536503354cbe91',
            pageId: parentForDuplicate._id.toString(),
            body: 'duplicateBody',
          },
          {
            id: '600d395667536503354cbe92',
            pageId: childForDuplicate._id.toString(),
            body: 'duplicateChildBody',
          },
        ],
      });
    }

    generalXssFilterProcessSpy = vi.spyOn(generalXssFilter, 'process');

    /**
     * getParentAndFillAncestors
     */
    const pageIdPAF1 = new mongoose.Types.ObjectId();
    const pageIdPAF2 = new mongoose.Types.ObjectId();
    const pageIdPAF3 = new mongoose.Types.ObjectId();

    const existingPAF1 = await Page.findOne({ path: '/PAF1' });
    if (existingPAF1 == null) {
      await Page.insertMany([
        {
          _id: pageIdPAF1,
          path: '/PAF1',
          grant: Page.GRANT_PUBLIC,
          creator: dummyUser1,
          lastUpdateUser: dummyUser1._id,
          isEmpty: false,
          parent: rootPage._id,
          descendantCount: 0,
        },
        {
          _id: pageIdPAF2,
          path: '/emp_anc3',
          grant: Page.GRANT_PUBLIC,
          isEmpty: true,
          descendantCount: 1,
          parent: rootPage._id,
        },
        {
          path: '/emp_anc3/PAF3',
          grant: Page.GRANT_PUBLIC,
          creator: dummyUser1,
          lastUpdateUser: dummyUser1._id,
          isEmpty: false,
          descendantCount: 0,
          parent: pageIdPAF2,
        },
        {
          _id: pageIdPAF3,
          path: '/emp_anc4',
          grant: Page.GRANT_PUBLIC,
          isEmpty: true,
          descendantCount: 1,
          parent: rootPage._id,
        },
        {
          path: '/emp_anc4/PAF4',
          grant: Page.GRANT_PUBLIC,
          creator: dummyUser1,
          lastUpdateUser: dummyUser1._id,
          isEmpty: false,
          descendantCount: 0,
          parent: pageIdPAF3,
        },
        {
          path: '/emp_anc4',
          grant: Page.GRANT_OWNER,
          grantedUsers: [dummyUser1._id],
          creator: dummyUser1,
          lastUpdateUser: dummyUser1._id,
          isEmpty: false,
        },
        {
          path: '/get_parent_A',
          creator: dummyUser1,
          lastUpdateUser: dummyUser1,
          parent: null,
        },
        {
          path: '/get_parent_A/get_parent_B',
          creator: dummyUser1,
          lastUpdateUser: dummyUser1,
          parent: null,
        },
        {
          path: '/get_parent_C',
          creator: dummyUser1,
          lastUpdateUser: dummyUser1,
          parent: rootPage._id,
        },
        {
          path: '/get_parent_C/get_parent_D',
          creator: dummyUser1,
          lastUpdateUser: dummyUser1,
          parent: null,
        },
      ]);
    }
  });

  describe('rename page without using renameDescendantsWithStreamSpy', () => {
    it('rename page with different tree with isRecursively [deeper]', async () => {
      assert(parentForRename6 != null);
      const resultPage = await crowi.pageService.renamePage(
        parentForRename6,
        '/parentForRename6/renamedChild',
        testUser1,
        { isRecursively: true },
        { ip: '::ffff:127.0.0.1', endpoint: '/_api/v3/pages/rename' },
      );
      const wrongPage = await Page.findOne({
        path: '/parentForRename6/renamedChild/renamedChild',
      });
      const expectPage1 = await Page.findOne({
        path: '/parentForRename6/renamedChild',
      });
      const expectPage2 = await Page.findOne({
        path: '/parentForRename6-2021H1',
      });

      assert(resultPage != null);
      expect(resultPage.path).toEqual(expectPage1?.path);
      expect(expectPage2?.path).not.toBeNull();

      // Check that pages that are not to be renamed have not been renamed
      expect(wrongPage).toBeNull();
    });

    it('rename page with different tree with isRecursively [shallower]', async () => {
      assert(parentForRename7 != null);
      // setup
      expect(await Page.findOne({ path: '/level1' })).toBeNull();
      expect(await Page.findOne({ path: '/level1/level2' })).not.toBeNull();
      expect(
        await Page.findOne({ path: '/level1/level2/child' }),
      ).not.toBeNull();
      expect(
        await Page.findOne({ path: '/level1/level2/level2' }),
      ).not.toBeNull();
      expect(await Page.findOne({ path: '/level1-2021H1' })).not.toBeNull();

      // when
      //   rename /level1/level2 --> /level1
      await crowi.pageService.renamePage(
        parentForRename7,
        '/level1',
        testUser1,
        { isRecursively: true },
        { ip: '::ffff:127.0.0.1', endpoint: '/_api/v3/pages/rename' },
      );

      // then
      expect(await Page.findOne({ path: '/level1' })).not.toBeNull();
      expect(await Page.findOne({ path: '/level1/child' })).not.toBeNull();
      expect(await Page.findOne({ path: '/level1/level2' })).not.toBeNull();
      expect(await Page.findOne({ path: '/level1/level2/child' })).toBeNull();
      expect(await Page.findOne({ path: '/level1/level2/level2' })).toBeNull();

      // Check that pages that are not to be renamed have not been renamed
      expect(await Page.findOne({ path: '/level1-2021H1' })).not.toBeNull();
    });
  });

  describe("'updateMany' emitted while renaming descendants", () => {
    let pageEventSpy: MockInstance;

    beforeEach(() => {
      pageEventSpy = vi.spyOn(crowi.pageService.pageEvent, 'emit');
    });

    afterEach(() => {
      pageEventSpy.mockRestore();
    });

    const updateManyCalls = (): Array<{
      pages: Array<{ path: string }>;
      extras: PageUpdateManyEventExtras;
    }> =>
      pageEventSpy.mock.calls
        .filter(([eventName]) => eventName === 'updateMany')
        .map(([, pages, , extras]) => ({ pages, extras }));

    it('carries the page-path prefixes and the pre-rename paths for the legacy (v4) process', async () => {
      await Page.insertMany(
        ['/v4RenameTarget', '/v4RenameTarget/a', '/v4RenameTarget/b'].map(
          (path) => ({
            path,
            grant: Page.GRANT_PUBLIC,
            creator: testUser1,
            lastUpdateUser: testUser1,
          }),
        ),
      );
      const target = await Page.findOne({ path: '/v4RenameTarget' });
      assert(target != null);

      await (crowi.pageService as any).renameDescendantsWithStreamV4(
        target,
        '/v4Renamed',
        testUser1,
        {},
      );

      const calls = updateManyCalls();
      expect(calls).toHaveLength(1);
      expect(calls[0].extras).toEqual({
        scope: 'listed-pages',
        oldPagePathPrefix: '/v4RenameTarget',
        newPagePathPrefix: '/v4Renamed',
      });
      expect(calls[0].pages.map((p) => p.path).sort()).toEqual([
        '/v4RenameTarget/a',
        '/v4RenameTarget/b',
      ]);
      expect(await Page.exists({ path: '/v4Renamed/a' })).not.toBeNull();
    });

    it('carries the page-path prefixes in every batch for the v5 page tree', async () => {
      const [target] = await Page.insertMany([
        {
          path: '/v5RenameTarget',
          parent: rootPage._id,
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        },
      ]);
      // More children than one batch (BULK_REINDEX_SIZE = 100) holds.
      await Page.insertMany(
        Array.from({ length: 101 }, (_, i) => ({
          path: `/v5RenameTarget/child${i}`,
          parent: target._id,
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        })),
      );

      await (crowi.pageService as any).renameDescendantsWithStream(
        target,
        '/v5Renamed',
        testUser1,
        {},
        new Set(),
      );

      const calls = updateManyCalls();
      expect(calls).toHaveLength(2);
      for (const { extras, pages } of calls) {
        expect(extras).toEqual({
          scope: 'subtree',
          oldPagePathPrefix: '/v5RenameTarget',
          newPagePathPrefix: '/v5Renamed',
          operation: expect.any(Object),
        });
        for (const page of pages) {
          expect(page.path.startsWith('/v5RenameTarget/')).toBe(true);
        }
      }
    });

    it('tags every batch of a resumed v5 rename with the same operation', async () => {
      const from = '/v5ResumeTarget';
      const to = '/v5Resumed';
      const target = await Page.create({
        path: to,
        parent: rootPage._id,
        grant: Page.GRANT_PUBLIC,
        creator: testUser1,
        lastUpdateUser: testUser1,
      });
      // More children than one batch (BULK_REINDEX_SIZE = 100) holds.
      await Page.insertMany(
        Array.from({ length: 101 }, (_, i) => ({
          path: `${from}/child${i}`,
          parent: target._id,
          grant: Page.GRANT_PUBLIC,
          creator: testUser1,
          lastUpdateUser: testUser1,
        })),
      );
      const pageOp = await PageOperation.create({
        actionType: PageActionType.Rename,
        actionStage: PageActionStage.Sub,
        fromPath: from,
        toPath: to,
        page: { ...target.toObject(), path: from },
        user: { _id: testUser1._id },
        options: {},
        unprocessableExpiryDate: null,
      });

      await resumeRenameToTheEnd(crowi, target, pageOp);
      expect(await PageOperation.exists({ _id: pageOp._id })).toBeNull();

      const calls = updateManyCalls().filter(({ pages }) =>
        pages.every((page) => page.path.startsWith(`${from}/`)),
      );
      expect(calls).toHaveLength(2);
      for (const { extras } of calls) {
        expect(extras).toEqual({
          scope: 'resumed-subtree',
          oldPagePathPrefix: from,
          newPagePathPrefix: to,
          operation: expect.any(Object),
        });
      }
      const operations = calls.map(
        ({ extras }) => (extras as { operation: object }).operation,
      );
      expect(operations[0]).toBe(operations[1]);
    });
  });

  describe('rename page', () => {
    let pageEventSpy: MockInstance;
    let renameDescendantsWithStreamSpy: MockInstance;
    const dateToUse = new Date(2000, 1, 1, 0, 0, 0);

    beforeEach(async () => {
      // mock new Date() and Date.now()
      vi.useFakeTimers();
      vi.setSystemTime(dateToUse);

      pageEventSpy = vi
        .spyOn(crowi.pageService.pageEvent, 'emit')
        .mockImplementation(() => true);
      renameDescendantsWithStreamSpy = vi
        .spyOn(crowi.pageService as any, 'renameDescendantsWithStreamV4')
        .mockImplementation(() => Promise.resolve());
    });

    describe('renamePage()', () => {
      it('rename page without options', async () => {
        assert(parentForRename1 != null);
        const resultPage = await crowi.pageService.renamePage(
          parentForRename1,
          '/renamed1',
          testUser2,
          {},
          { ip: '::ffff:127.0.0.1', endpoint: '/_api/v3/pages/rename' },
        );

        expect(generalXssFilterProcessSpy).toHaveBeenCalled();

        expect(pageEventSpy).toHaveBeenCalledWith(
          'rename',
          expect.objectContaining({ newPath: '/renamed1', user: testUser2 }),
        );

        assert(resultPage != null);
        expect(resultPage.path).toBe('/renamed1');
        expect(resultPage.updatedAt).toEqual(parentForRename1.updatedAt);
        expect(resultPage.lastUpdateUser).toEqual(testUser1._id);
      });

      it('rename page with updateMetadata option', async () => {
        assert(parentForRename2 != null);
        const resultPage = await crowi.pageService.renamePage(
          parentForRename2,
          '/renamed2',
          testUser2,
          { updateMetadata: true },
          { ip: '::ffff:127.0.0.1', endpoint: '/_api/v3/pages/rename' },
        );

        expect(generalXssFilterProcessSpy).toHaveBeenCalled();

        expect(pageEventSpy).toHaveBeenCalledWith(
          'rename',
          expect.objectContaining({ newPath: '/renamed2', user: testUser2 }),
        );

        assert(resultPage != null);
        expect(resultPage.path).toBe('/renamed2');
        expect(resultPage.updatedAt).toEqual(dateToUse);
        expect(resultPage.lastUpdateUser).toEqual(testUser2._id);
      });

      it('rename page with createRedirectPage option', async () => {
        assert(parentForRename3 != null);
        const resultPage = await crowi.pageService.renamePage(
          parentForRename3,
          '/renamed3',
          testUser2,
          { createRedirectPage: true },
          { ip: '::ffff:127.0.0.1', endpoint: '/_api/v3/pages/rename' },
        );

        expect(generalXssFilterProcessSpy).toHaveBeenCalled();
        expect(pageEventSpy).toHaveBeenCalledWith(
          'rename',
          expect.objectContaining({ newPath: '/renamed3', user: testUser2 }),
        );

        assert(resultPage != null);
        expect(resultPage.path).toBe('/renamed3');
        expect(resultPage.updatedAt).toEqual(parentForRename3.updatedAt);
        expect(resultPage.lastUpdateUser).toEqual(testUser1._id);
      });

      it('rename page with isRecursively', async () => {
        assert(parentForRename4 != null);
        const resultPage = await crowi.pageService.renamePage(
          parentForRename4,
          '/renamed4',
          testUser2,
          { isRecursively: true },
          { ip: '::ffff:127.0.0.1', endpoint: '/_api/v3/pages/rename' },
        );

        expect(generalXssFilterProcessSpy).toHaveBeenCalled();
        expect(renameDescendantsWithStreamSpy).toHaveBeenCalled();
        expect(pageEventSpy).toHaveBeenCalledWith(
          'rename',
          expect.objectContaining({ newPath: '/renamed4', user: testUser2 }),
        );

        assert(resultPage != null);
        expect(resultPage.path).toBe('/renamed4');
        expect(resultPage.updatedAt).toEqual(parentForRename4.updatedAt);
        expect(resultPage.lastUpdateUser).toEqual(testUser1._id);
      });

      it('rename page with different tree with isRecursively', async () => {
        assert(parentForRename5 != null);
        const resultPage = await crowi.pageService.renamePage(
          parentForRename5,
          '/parentForRename5/renamedChild',
          testUser1,
          { isRecursively: true },
          { ip: '::ffff:127.0.0.1', endpoint: '/_api/v3/pages/rename' },
        );
        const wrongPage = await Page.findOne({
          path: '/parentForRename5/renamedChild/renamedChild',
        });
        const expectPage = await Page.findOne({
          path: '/parentForRename5/renamedChild',
        });

        assert(resultPage != null);
        expect(resultPage.path).toEqual(expectPage?.path);
        expect(wrongPage).toBeNull();
      });
    });

    it('renameDescendants without options', async () => {
      assert(childForRename1 != null);
      const rename: PageUpdateManyEventExtras = {
        scope: 'listed-pages',
        oldPagePathPrefix: '/parentForRename1',
        newPagePathPrefix: '/renamed1',
      };

      await (crowi.pageService as any).renameDescendantsV4(
        [childForRename1],
        testUser2,
        {},
        rename,
      );
      const resultPage = await Page.findOne({ path: '/renamed1/child' });

      expect(resultPage).not.toBeNull();
      expect(pageEventSpy).toHaveBeenCalledWith(
        'updateMany',
        [childForRename1],
        testUser2,
        rename,
      );

      expect(resultPage?.path).toBe('/renamed1/child');
      expect(resultPage?.updatedAt).toEqual(childForRename1.updatedAt);
      expect(resultPage?.lastUpdateUser).toEqual(testUser1._id);
    });

    it('renameDescendants with updateMetadata option', async () => {
      assert(childForRename2 != null);
      const rename: PageUpdateManyEventExtras = {
        scope: 'listed-pages',
        oldPagePathPrefix: '/parentForRename2',
        newPagePathPrefix: '/renamed2',
      };

      await (crowi.pageService as any).renameDescendantsV4(
        [childForRename2],
        testUser2,
        { updateMetadata: true },
        rename,
      );
      const resultPage = await Page.findOne({ path: '/renamed2/child' });

      expect(resultPage).not.toBeNull();
      expect(pageEventSpy).toHaveBeenCalledWith(
        'updateMany',
        [childForRename2],
        testUser2,
        rename,
      );

      expect(resultPage?.path).toBe('/renamed2/child');
      expect(resultPage?.updatedAt).toEqual(dateToUse);
      expect(resultPage?.lastUpdateUser).toEqual(testUser2._id);
    });

    it('renameDescendants with createRedirectPage option', async () => {
      assert(childForRename3 != null);
      const rename: PageUpdateManyEventExtras = {
        scope: 'listed-pages',
        oldPagePathPrefix: '/parentForRename3',
        newPagePathPrefix: '/renamed3',
      };

      await (crowi.pageService as any).renameDescendantsV4(
        [childForRename3],
        testUser2,
        { createRedirectPage: true },
        rename,
      );
      const resultPage = await Page.findOne({ path: '/renamed3/child' });

      expect(resultPage).not.toBeNull();
      expect(pageEventSpy).toHaveBeenCalledWith(
        'updateMany',
        [childForRename3],
        testUser2,
        rename,
      );

      expect(resultPage?.path).toBe('/renamed3/child');
      expect(resultPage?.updatedAt).toEqual(childForRename3.updatedAt);
      expect(resultPage?.lastUpdateUser).toEqual(testUser1._id);
    });
  });

  describe('getParentAndFillAncestors', () => {
    it('return parent if exist', async () => {
      const page1 = await Page.findOne({ path: '/PAF1' });
      assert(page1 != null);
      const parent = await crowi.pageService.getParentAndFillAncestorsByUser(
        dummyUser1,
        page1.path,
      );
      expect(parent).toBeTruthy();
      expect(page1.parent).toStrictEqual(parent._id);
    });

    it('create parent and ancestors when they do not exist, and return the new parent', async () => {
      const path1 = '/emp_anc1';
      const path2 = '/emp_anc1/emp_anc2';
      const path3 = '/emp_anc1/emp_anc2/PAF2';
      const _page1 = await Page.findOne({ path: path1 }); // not exist
      const _page2 = await Page.findOne({ path: path2 }); // not exist
      const _page3 = await Page.findOne({ path: path3 }); // not exist
      expect(_page1).toBeNull();
      expect(_page2).toBeNull();
      expect(_page3).toBeNull();

      const parent = await crowi.pageService.getParentAndFillAncestorsByUser(
        dummyUser1,
        path3,
      );
      const page1 = await Page.findOne({ path: path1 });
      const page2 = await Page.findOne({ path: path2 });
      const page3 = await Page.findOne({ path: path3 });

      expect(parent._id).toStrictEqual(page2?._id);
      expect(parent.path).toStrictEqual(page2?.path);
      expect(parent.parent).toStrictEqual(page2?.parent);

      expect(parent).toBeTruthy();
      expect(page1).toBeTruthy();
      expect(page2).toBeTruthy();
      expect(page3).toBeNull();

      expect(page1?.parent).toStrictEqual(rootPage._id);
      expect(page2?.parent).toStrictEqual(page1?._id);
    });

    it('return parent even if the parent page is empty', async () => {
      const path1 = '/emp_anc3';
      const path2 = '/emp_anc3/PAF3';
      const _page1 = await Page.findOne({ path: path1, isEmpty: true });
      const _page2 = await Page.findOne({ path: path2, isEmpty: false });
      expect(_page1).toBeTruthy();
      expect(_page2).toBeTruthy();
      assert(_page2 != null);

      const parent = await crowi.pageService.getParentAndFillAncestorsByUser(
        dummyUser1,
        _page2.path,
      );
      const page1 = await Page.findOne({ path: path1, isEmpty: true }); // parent
      const page2 = await Page.findOne({ path: path2, isEmpty: false });

      // check for the parent (should be the same as page1)
      expect(parent._id).toStrictEqual(page1?._id);
      expect(parent.path).toStrictEqual(page1?.path);
      expect(parent.parent).toStrictEqual(page1?.parent);

      expect(page1?.parent).toStrictEqual(rootPage._id);
      expect(page2?.parent).toStrictEqual(page1?._id);
    });
  });
});
