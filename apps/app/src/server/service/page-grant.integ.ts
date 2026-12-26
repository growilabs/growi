import assert from 'node:assert';
import { GroupType, type IPage, PageGrant } from '@growi/core';
import mongoose from 'mongoose';
import { beforeAll, describe, expect, it } from 'vitest';

import { getInstance } from '^/test/setup/crowi';

import { ExternalGroupProviderType } from '~/features/external-user-group/interfaces/external-user-group';
import type { ExternalUserGroupRow } from '~/features/external-user-group/server/models/external-user-group';
import ExternalUserGroupRelation from '~/features/external-user-group/server/models/external-user-group-relation';
import { UserGroupPageGrantStatus } from '~/interfaces/page';
import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import UserGroup, { type UserGroupDocument } from '~/server/models/user-group';
import UserGroupRelation from '~/server/models/user-group-relation';
import type { IPageGrantService } from '~/server/service/page-grant';
import { prisma } from '~/utils/prisma';

/*
 * There are 3 grant types to test.
 * GRANT_PUBLIC, GRANT_OWNER, GRANT_USER_GROUP
 */
// Prisma result rows materialize their `_id` alias lazily, so two rows of the same group
// are not structurally equal; compare the applicable groups by identity instead.
const identifyApplicable = (res: Record<string, unknown>) => {
  const userGroupData = res[PageGrant.GRANT_USER_GROUP] as
    | {
        applicableGroups?: { type: string; item: { _id: unknown } }[];
      }
    | undefined;
  return {
    ...res,
    [PageGrant.GRANT_USER_GROUP]: userGroupData?.applicableGroups?.map(
      (group) => ({ type: group.type, id: String(group.item._id) }),
    ),
  };
};

describe('PageGrantService', () => {
  /*
   * models
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let User: any;
  let Page: PageModel;

  /*
   * global instances
   */
  let crowi: Crowi;
  let pageGrantService: IPageGrantService;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let user1: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let user2: any;

  let groupParent: UserGroupDocument;
  let groupChild: UserGroupDocument;
  let differentTreeGroup: UserGroupDocument;

  let externalGroupParent: ExternalUserGroupRow;
  let externalGroupChild: ExternalUserGroupRow;

  const userGroupIdParent = new mongoose.Types.ObjectId();
  const externalUserGroupIdParent = new mongoose.Types.ObjectId();

  let rootPage: PageDocument;
  let rootPublicPage: PageDocument;
  let rootOnlyMePage: PageDocument;
  let rootOnlyInsideTheGroup: PageDocument;
  let emptyPage1: PageDocument;
  let emptyPage2: PageDocument;
  let emptyPage3: PageDocument;
  const emptyPagePath1 = '/E1';
  const emptyPagePath2 = '/E2';
  const emptyPagePath3 = '/E3';

  let multipleGroupTreesAndUsersPage: PageDocument;

  const pageRootPublicPath = '/Public';
  const pageRootGroupParentPath = '/GroupParent';
  const pageMultipleGroupTreesAndUsersPath = '/MultipleGroupTreesAndUsers';

  const v4PageRootOnlyMePagePath = '/v4OnlyMe';
  const v4PageRootAnyoneWithTheLinkPagePath = '/v4AnyoneWithTheLink';
  const v4PageRootOnlyInsideTheGroupPagePath = '/v4OnlyInsideTheGroup';

  const pagePublicOnlyMePath = `${pageRootPublicPath}/OnlyMe`;
  const pagePublicAnyoneWithTheLinkPath = `${pageRootPublicPath}/AnyoneWithTheLink`;
  const pagePublicOnlyInsideTheGroupPath = `${pageRootPublicPath}/OnlyInsideTheGroup`;

  const pageOnlyMePublicPath = `${v4PageRootOnlyMePagePath}/Public`;
  const pageOnlyMeAnyoneWithTheLinkPath = `${v4PageRootOnlyMePagePath}/AnyoneWithTheLink`;
  const pageOnlyMeOnlyInsideTheGroupPath = `${v4PageRootOnlyMePagePath}/OnlyInsideTheGroup`;

  const pageOnlyInsideTheGroupPublicPath = `${v4PageRootOnlyInsideTheGroupPagePath}/Public`;
  const pageOnlyInsideTheGroupOnlyMePath = `${v4PageRootOnlyInsideTheGroupPagePath}/OnlyMe`;
  const pageOnlyInsideTheGroupAnyoneWithTheLinkPath = `${v4PageRootOnlyInsideTheGroupPagePath}/AnyoneWithTheLink`;
  const pageE1PublicPath = '/E1/Public';
  const pageE2User1Path = '/E2/User1';
  const pageE3GroupParentPath = '/E3/GroupParent';
  const pageE3GroupChildPath = '/E3/GroupChild';
  const pageE3User1Path = '/E3/User1';

  // getPageGroupGrantData test data
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let user3: any;
  let groupGrantDataTestChildPagePath: string;
  let groupGrantDataTestParentUserGroupId: mongoose.Types.ObjectId;
  let groupGrantDataTestChildUserGroupId: mongoose.Types.ObjectId;
  let groupGrantDataTestExternalUserGroupId: mongoose.Types.ObjectId;
  let groupGrantDataTestExternalUserGroupId2: mongoose.Types.ObjectId;

  const createDocumentsToTestIsGrantNormalized = async () => {
    // Users
    await User.insertMany([
      { name: 'User1', username: 'User1', email: 'user1@example.com' },
      { name: 'User2', username: 'User2', email: 'user2@example.com' },
    ]);

    user1 = await User.findOne({ username: 'User1' });
    user2 = await User.findOne({ username: 'User2' });

    await UserGroup.insertMany([
      {
        _id: userGroupIdParent,
        name: 'GroupParent',
        parent: null,
      },
      {
        name: 'GroupChild',
        parent: userGroupIdParent,
      },
      {
        name: 'DifferentTreeGroup',
        parent: null,
      },
    ]);

    groupParent = (await UserGroup.findOne({ name: 'GroupParent' }))!;
    groupChild = (await UserGroup.findOne({ name: 'GroupChild' }))!;
    differentTreeGroup = (await UserGroup.findOne({
      name: 'DifferentTreeGroup',
    }))!;

    // UserGroupRelations
    await UserGroupRelation.insertMany([
      {
        relatedGroup: groupParent._id,
        relatedUser: user1._id,
      },
      {
        relatedGroup: groupParent._id,
        relatedUser: user2._id,
      },
      {
        relatedGroup: groupChild._id,
        relatedUser: user1._id,
      },
      {
        relatedGroup: differentTreeGroup._id,
        relatedUser: user1._id,
      },
    ]);

    await prisma.externalusergroups.createMany({
      data: [
        {
          id: externalUserGroupIdParent.toString(),
          name: 'ExternalGroupParent',
          externalId: 'ExternalGroupParent',
          provider: ExternalGroupProviderType.ldap,
          parentId: null,
        },
        {
          name: 'ExternalGroupChild',
          externalId: 'ExternalGroupChild',
          provider: ExternalGroupProviderType.ldap,
          parentId: externalUserGroupIdParent.toString(),
        },
      ],
    });

    const _externalGroupParent = await prisma.externalusergroups.findFirst({
      where: { name: 'ExternalGroupParent' },
    });
    assert(_externalGroupParent != null); // should not be null
    externalGroupParent = _externalGroupParent;
    const _externalGroupChild = await prisma.externalusergroups.findFirst({
      where: { name: 'ExternalGroupChild' },
    });
    assert(_externalGroupChild != null); // should not be null
    externalGroupChild = _externalGroupChild;

    await ExternalUserGroupRelation.insertMany([
      {
        relatedGroup: externalGroupParent._id,
        relatedUser: user1._id,
      },
      {
        relatedGroup: externalGroupParent._id,
        relatedUser: user2._id,
      },
      {
        relatedGroup: externalGroupChild._id,
        relatedUser: user1._id,
      },
    ]);

    // Root page (Depth: 0)
    rootPage = (await Page.findOne({ path: '/' }))!;

    // Empty pages (Depth: 1)
    await Page.insertMany([
      {
        path: emptyPagePath1,
        grant: Page.GRANT_PUBLIC,
        isEmpty: true,
        parent: rootPage._id,
      },
      {
        path: emptyPagePath2,
        grant: Page.GRANT_PUBLIC,
        isEmpty: true,
        parent: rootPage._id,
      },
      {
        path: emptyPagePath3,
        grant: Page.GRANT_PUBLIC,
        isEmpty: true,
        parent: rootPage._id,
      },
      {
        path: pageRootPublicPath,
        grant: Page.GRANT_PUBLIC,
        creator: user1,
        lastUpdateUser: user1,
        grantedUsers: null,
        grantedGroups: [],
        parent: rootPage._id,
      },
      {
        path: pageRootGroupParentPath,
        grant: Page.GRANT_USER_GROUP,
        creator: user1,
        lastUpdateUser: user1,
        grantedUsers: null,
        grantedGroups: [
          { item: groupParent._id, type: GroupType.userGroup },
          { item: externalGroupParent._id, type: GroupType.externalUserGroup },
        ],
        parent: rootPage._id,
      },
      {
        path: pageMultipleGroupTreesAndUsersPath,
        grant: Page.GRANT_USER_GROUP,
        creator: user1,
        lastUpdateUser: user1,
        grantedUsers: null,
        grantedGroups: [
          { item: groupParent._id, type: GroupType.userGroup },
          { item: differentTreeGroup._id, type: GroupType.userGroup },
        ],
        parent: null,
      },
    ]);

    multipleGroupTreesAndUsersPage = (await Page.findOne({
      path: pageMultipleGroupTreesAndUsersPath,
    }))!;

    await Page.insertMany([
      // Root Page
      {
        path: rootPage,
        grant: Page.GRANT_PUBLIC,
        parent: null,
      },
      // OnlyMe v4
      {
        path: v4PageRootOnlyMePagePath,
        grant: Page.GRANT_OWNER,
        grantedUsers: [user1._id],
        parent: null,
      },
      // AnyoneWithTheLink v4
      {
        path: v4PageRootAnyoneWithTheLinkPagePath,
        grant: Page.GRANT_RESTRICTED,
        parent: null,
      },
      // OnlyInsideTheGroup v4
      {
        path: v4PageRootOnlyInsideTheGroupPagePath,
        grant: Page.GRANT_USER_GROUP,
        parent: null,
        grantedGroups: [
          { item: groupParent._id, type: GroupType.userGroup },
          { item: externalGroupParent._id, type: GroupType.externalUserGroup },
        ],
      },
    ]);

    rootPublicPage = (await Page.findOne({ path: pageRootPublicPath }))!;
    rootOnlyMePage = (await Page.findOne({ path: v4PageRootOnlyMePagePath }))!;
    rootOnlyInsideTheGroup = (await Page.findOne({
      path: v4PageRootOnlyInsideTheGroupPagePath,
    }))!;

    // Leaf pages (Depth: 2)
    await Page.insertMany([
      /*
       * Parent is public
       */
      {
        path: pagePublicOnlyMePath,
        grant: Page.GRANT_OWNER,
        parent: rootPublicPage._id,
      },
      {
        path: pagePublicAnyoneWithTheLinkPath,
        grant: Page.GRANT_RESTRICTED,
        parent: rootPublicPage._id,
      },
      {
        path: pagePublicOnlyInsideTheGroupPath,
        grant: Page.GRANT_USER_GROUP,
        parent: rootPublicPage._id,
      },
      /*
       * Parent is onlyMe
       */
      {
        path: pageOnlyMePublicPath,
        grant: Page.GRANT_PUBLIC,
        parent: rootOnlyMePage._id,
      },
      {
        path: pageOnlyMeAnyoneWithTheLinkPath,
        grant: Page.GRANT_RESTRICTED,
        parent: rootOnlyMePage._id,
      },
      {
        path: pageOnlyMeOnlyInsideTheGroupPath,
        grant: Page.GRANT_USER_GROUP,
        parent: rootOnlyMePage._id,
      },
      /*
       * Parent is OnlyInsideTheGroup
       */
      {
        path: pageOnlyInsideTheGroupPublicPath,
        grant: Page.GRANT_PUBLIC,
        parent: rootOnlyInsideTheGroup._id,
      },
      {
        path: pageOnlyInsideTheGroupOnlyMePath,
        grant: Page.GRANT_PUBLIC,
        parent: rootOnlyInsideTheGroup._id,
      },
      {
        path: pageOnlyInsideTheGroupAnyoneWithTheLinkPath,
        grant: Page.GRANT_PUBLIC,
        parent: rootOnlyInsideTheGroup._id,
      },
    ]);

    emptyPage1 = (await Page.findOne({ path: emptyPagePath1 }))!;
    emptyPage2 = (await Page.findOne({ path: emptyPagePath2 }))!;
    emptyPage3 = (await Page.findOne({ path: emptyPagePath3 }))!;

    // Leaf pages (Depth: 2)
    await Page.insertMany([
      {
        path: pageE1PublicPath,
        grant: Page.GRANT_PUBLIC,
        creator: user1,
        lastUpdateUser: user1,
        grantedUsers: null,
        grantedGroups: [],
        parent: emptyPage1._id,
      },
      {
        path: pageE2User1Path,
        grant: Page.GRANT_OWNER,
        creator: user1,
        lastUpdateUser: user1,
        grantedUsers: [user1._id],
        grantedGroups: [],
        parent: emptyPage2._id,
      },
      {
        path: pageE3GroupParentPath,
        grant: Page.GRANT_USER_GROUP,
        creator: user1,
        lastUpdateUser: user1,
        grantedUsers: null,
        grantedGroups: [
          { item: groupParent._id, type: GroupType.userGroup },
          { item: externalGroupParent._id, type: GroupType.externalUserGroup },
        ],
        parent: emptyPage3._id,
      },
      {
        path: pageE3GroupChildPath,
        grant: Page.GRANT_USER_GROUP,
        creator: user1,
        lastUpdateUser: user1,
        grantedUsers: null,
        grantedGroups: [
          { item: groupChild._id, type: GroupType.userGroup },
          { item: externalGroupChild._id, type: GroupType.externalUserGroup },
        ],
        parent: emptyPage3._id,
      },
      {
        path: pageE3User1Path,
        grant: Page.GRANT_OWNER,
        creator: user1,
        lastUpdateUser: user1,
        grantedUsers: [user1._id],
        grantedGroups: [],
        parent: emptyPage3._id,
      },
    ]);
  };

  const createDocumentsToTestGetPageGroupGrantData = async () => {
    await User.insertMany([
      { name: 'User3', username: 'User3', email: 'user3@example.com' },
    ]);
    user3 = await User.findOne({ username: 'User3' });

    groupGrantDataTestParentUserGroupId = new mongoose.Types.ObjectId();
    groupGrantDataTestChildUserGroupId = new mongoose.Types.ObjectId();
    await UserGroup.insertMany([
      {
        _id: groupGrantDataTestParentUserGroupId, // cannotGrant
        name: 'groupGrantDataTestParentGroup',
        parent: null,
      },
      {
        _id: groupGrantDataTestChildUserGroupId, // isGranted
        name: 'groupGrantDataTestChildGroup',
        parent: groupGrantDataTestParentUserGroupId,
      },
    ]);

    await UserGroupRelation.insertMany([
      {
        relatedGroup: groupGrantDataTestParentUserGroupId._id,
        relatedUser: user3._id,
      },
      {
        relatedGroup: groupGrantDataTestChildUserGroupId._id,
        relatedUser: user3._id,
      },
    ]);

    groupGrantDataTestExternalUserGroupId = new mongoose.Types.ObjectId();
    groupGrantDataTestExternalUserGroupId2 = new mongoose.Types.ObjectId();
    await prisma.externalusergroups.createMany({
      data: [
        {
          id: groupGrantDataTestExternalUserGroupId.toString(),
          name: 'groupGrantDataTestExternalGroup',
          externalId: 'groupGrantDataTestExternalGroup',
          provider: ExternalGroupProviderType.ldap,
          parentId: null,
        },
        {
          id: groupGrantDataTestExternalUserGroupId2.toString(),
          name: 'groupGrantDataTestExternalGroup2',
          externalId: 'groupGrantDataTestExternalGroup2',
          provider: ExternalGroupProviderType.ldap,
          parentId: null,
        },
      ],
    });

    await ExternalUserGroupRelation.insertMany([
      {
        relatedGroup: groupGrantDataTestExternalUserGroupId._id,
        relatedUser: user3._id,
      },
    ]);

    const groupGrantDataTestParentPagePath = '/groupGrantDataTestParentPage';
    const groupGrantDataTestParentPageId = new mongoose.Types.ObjectId();
    groupGrantDataTestChildPagePath =
      '/groupGrantDataTestParentPage/groupGrantDataTestChildPagePath';
    await Page.insertMany([
      {
        _id: groupGrantDataTestParentPageId,
        path: groupGrantDataTestParentPagePath,
        grant: Page.GRANT_USER_GROUP,
        creator: user3._id,
        lastUpdateUser: user3._id,
        grantedUsers: null,
        grantedGroups: [
          {
            item: groupGrantDataTestChildUserGroupId._id,
            type: GroupType.userGroup,
          },
          {
            item: groupGrantDataTestExternalUserGroupId._id,
            type: GroupType.externalUserGroup,
          },
          {
            item: groupGrantDataTestExternalUserGroupId2._id,
            type: GroupType.externalUserGroup,
          },
        ],
        parent: rootPage._id,
      },
      {
        path: groupGrantDataTestChildPagePath,
        grant: Page.GRANT_USER_GROUP,
        creator: user3._id,
        lastUpdateUser: user3._id,
        grantedUsers: null,
        grantedGroups: [
          {
            item: groupGrantDataTestChildUserGroupId._id,
            type: GroupType.userGroup,
          },
          {
            item: groupGrantDataTestExternalUserGroupId2._id,
            type: GroupType.externalUserGroup,
          },
        ],
        parent: groupGrantDataTestParentPageId,
      },
    ]);
  };

  /*
   * prepare before all tests
   */
  beforeAll(async () => {
    crowi = await getInstance();

    pageGrantService = crowi.pageGrantService;

    User = mongoose.model('User');
    Page = mongoose.model<IPage, PageModel>('Page');

    // Ensure root page exists (required for page hierarchy)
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

    await createDocumentsToTestIsGrantNormalized();
    await createDocumentsToTestGetPageGroupGrantData();
  });

  describe('Test isGrantNormalized method with shouldCheckDescendants false', () => {
    it('Should return true when Ancestor: root, Target: public', async () => {
      const targetPath = '/NEW';
      const grant = Page.GRANT_PUBLIC;
      const grantedUserIds = undefined;
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];
      const shouldCheckDescendants = false;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(true);
    });

    it('Should return true when Ancestor: root, Target: GroupParent', async () => {
      const targetPath = '/NEW_GroupParent';
      const grant = Page.GRANT_USER_GROUP;
      const grantedUserIds = undefined;
      const grantedGroupIds = [
        { item: groupParent._id, type: GroupType.userGroup },
        { item: externalGroupParent._id, type: GroupType.externalUserGroup },
      ];
      const shouldCheckDescendants = false;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(true);
    });

    it('Should return true when Ancestor: under-root public, Target: public', async () => {
      const targetPath = `${pageRootPublicPath}/NEW`;
      const grant = Page.GRANT_PUBLIC;
      const grantedUserIds = undefined;
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];
      const shouldCheckDescendants = false;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(true);
    });

    it('Should return true when Ancestor: under-root GroupParent, Target: GroupParent', async () => {
      const targetPath = `${pageRootGroupParentPath}/NEW`;
      const grant = Page.GRANT_USER_GROUP;
      const grantedUserIds = undefined;
      const grantedGroupIds = [
        { item: groupParent._id, type: GroupType.userGroup },
        { item: externalGroupParent._id, type: GroupType.externalUserGroup },
      ];
      const shouldCheckDescendants = false;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(true);
    });

    it('Should return true when Ancestor: public, Target: public', async () => {
      const targetPath = `${pageE1PublicPath}/NEW`;
      const grant = Page.GRANT_PUBLIC;
      const grantedUserIds = undefined;
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];
      const shouldCheckDescendants = false;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(true);
    });

    it('Should return true when Ancestor: owned by User1, Target: owned by User1', async () => {
      const targetPath = `${pageE2User1Path}/NEW`;
      const grant = Page.GRANT_OWNER;
      const grantedUserIds = [user1._id];
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];
      const shouldCheckDescendants = false;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(true);
    });

    it('Should return false when Ancestor: owned by GroupParent, Target: public', async () => {
      const targetPath = `${pageE3GroupParentPath}/NEW`;
      const grant = Page.GRANT_PUBLIC;
      const grantedUserIds = undefined;
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];
      const shouldCheckDescendants = false;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(false);
    });

    it('Should return false when Ancestor: owned by GroupChild, Target: GroupParent', async () => {
      const targetPath = `${pageE3GroupChildPath}/NEW`;
      const grant = Page.GRANT_USER_GROUP;
      const grantedUserIds = undefined;
      const grantedGroupIds = [
        { item: groupParent._id, type: GroupType.userGroup },
        { item: externalGroupParent._id, type: GroupType.externalUserGroup },
      ];
      const shouldCheckDescendants = false;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(false);
    });
  });

  /*
   * GRANT_RESTRICTED ("anyone with the link") is a link-only sharing mode
   * and is intentionally orthogonal to the page tree hierarchy.
   * A RESTRICTED child must be permitted under any parent grant.
   * See: https://github.com/growilabs/growi/issues/9315
   */
  describe('Test isGrantNormalized method for GRANT_RESTRICTED target', () => {
    it('Should return true when Ancestor: owned by User1, Target: anyone with the link', async () => {
      const targetPath = `${pageE2User1Path}/NEW`;
      const grant = Page.GRANT_RESTRICTED;
      const grantedUserIds = undefined;
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];
      const shouldCheckDescendants = false;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(true);
    });

    it('Should return true when Ancestor: owned by GroupParent, Target: anyone with the link', async () => {
      const targetPath = `${pageE3GroupParentPath}/NEW`;
      const grant = Page.GRANT_RESTRICTED;
      const grantedUserIds = undefined;
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];
      const shouldCheckDescendants = false;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(true);
    });

    it('Should return true when Ancestor: public, Target: anyone with the link', async () => {
      const targetPath = `${pageE1PublicPath}/NEW`;
      const grant = Page.GRANT_RESTRICTED;
      const grantedUserIds = undefined;
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];
      const shouldCheckDescendants = false;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(true);
    });

    it('Should still return false when Ancestor: owned by User1, Target: public (regression guard for non-RESTRICTED targets under OWNER)', async () => {
      const targetPath = `${pageE2User1Path}/NEW`;
      const grant = Page.GRANT_PUBLIC;
      const grantedUserIds = undefined;
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];
      const shouldCheckDescendants = false;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(false);
    });
  });

  describe('Test isGrantNormalized method with shouldCheckDescendants true', () => {
    it('Should return true when Target: public, Descendant: public', async () => {
      const targetPath = emptyPagePath1;
      const grant = Page.GRANT_PUBLIC;
      const grantedUserIds = undefined;
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];
      const shouldCheckDescendants = true;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(true);
    });

    it('Should return true when Target: owned by User1, Descendant: User1 only', async () => {
      const targetPath = emptyPagePath2;
      const grant = Page.GRANT_OWNER;
      const grantedUserIds = [user1._id];
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];
      const shouldCheckDescendants = true;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(true);
    });

    it('Should return true when Target: owned by GroupParent, Descendant: GroupParent, GroupChild and User1', async () => {
      const targetPath = emptyPagePath3;
      const grant = Page.GRANT_USER_GROUP;
      const grantedUserIds = undefined;
      const grantedGroupIds = [
        { item: groupParent._id, type: GroupType.userGroup },
        { item: externalGroupParent._id, type: GroupType.externalUserGroup },
      ];
      const shouldCheckDescendants = true;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(true);
    });

    it('Should return false when Target: owned by User1, Descendant: public', async () => {
      const targetPath = emptyPagePath1;
      const grant = Page.GRANT_OWNER;
      const grantedUserIds = [user1._id];
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];
      const shouldCheckDescendants = true;

      const result = await pageGrantService.isGrantNormalized(
        user1,
        targetPath,
        grant,
        grantedUserIds,
        grantedGroupIds,
        shouldCheckDescendants,
      );

      expect(result).toBe(false);
    });
  });

  describe('Test validateGrantChange method', () => {
    it('Should return true when Target: completely owned by User1 (belongs to all groups)', async () => {
      const grant = Page.GRANT_PUBLIC;
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];

      const result = await pageGrantService.validateGrantChange(
        user1,
        multipleGroupTreesAndUsersPage.grantedGroups,
        grant,
        grantedGroupIds,
      );

      expect(result).toBe(true);
    });

    it('Should return false when Target: partially owned by User2 (belongs to one of the groups), and change to public grant', async () => {
      const grant = Page.GRANT_PUBLIC;
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];

      const result = await pageGrantService.validateGrantChange(
        user2,
        multipleGroupTreesAndUsersPage.grantedGroups,
        grant,
        grantedGroupIds,
      );

      expect(result).toBe(false);
    });

    it('Should return false when Target: partially owned by User2 (belongs to one of the groups), and change to owner grant', async () => {
      const grant = Page.GRANT_OWNER;
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];

      const result = await pageGrantService.validateGrantChange(
        user2,
        multipleGroupTreesAndUsersPage.grantedGroups,
        grant,
        grantedGroupIds,
      );

      expect(result).toBe(false);
    });

    it('Should return false when Target: partially owned by User2 (belongs to one of the groups), and change to restricted grant', async () => {
      const grant = Page.GRANT_RESTRICTED;
      const grantedGroupIds: {
        item: mongoose.Types.ObjectId;
        type: GroupType;
      }[] = [];

      const result = await pageGrantService.validateGrantChange(
        user2,
        multipleGroupTreesAndUsersPage.grantedGroups,
        grant,
        grantedGroupIds,
      );

      expect(result).toBe(false);
    });

    it('Should return false when Target: partially owned by User2, and change to group grant without any groups of user2', async () => {
      const grant = Page.GRANT_USER_GROUP;
      const grantedGroupIds = [
        { item: differentTreeGroup._id, type: GroupType.userGroup },
      ];

      const result = await pageGrantService.validateGrantChange(
        user2,
        multipleGroupTreesAndUsersPage.grantedGroups,
        grant,
        grantedGroupIds,
      );

      expect(result).toBe(false);
    });
  });

  describe('Test validateGrantedGroupsAssignableByUser method', () => {
    // user2 belongs to groupParent and externalGroupParent, but not to groupChild or differentTreeGroup
    it('Should not check anything unless the grant is GRANT_USER_GROUP', async () => {
      await expect(
        pageGrantService.validateGrantedGroupsAssignableByUser(
          user2,
          Page.GRANT_PUBLIC,
          [],
        ),
      ).resolves.toBeUndefined();
    });

    it('Should reject GRANT_USER_GROUP without a group list', async () => {
      await expect(
        pageGrantService.validateGrantedGroupsAssignableByUser(
          user2,
          Page.GRANT_USER_GROUP,
          undefined,
        ),
      ).rejects.toThrow(/must not be empty/);
    });

    it('Should reject GRANT_USER_GROUP with an empty group list', async () => {
      await expect(
        pageGrantService.validateGrantedGroupsAssignableByUser(
          user2,
          Page.GRANT_USER_GROUP,
          [],
        ),
      ).rejects.toThrow(/must not be empty/);
    });

    it('Should accept a group the user belongs to', async () => {
      await expect(
        pageGrantService.validateGrantedGroupsAssignableByUser(
          user2,
          Page.GRANT_USER_GROUP,
          [{ item: groupParent._id, type: GroupType.userGroup }],
        ),
      ).resolves.toBeUndefined();
    });

    it('Should accept an external group the user belongs to', async () => {
      await expect(
        pageGrantService.validateGrantedGroupsAssignableByUser(
          user2,
          Page.GRANT_USER_GROUP,
          [
            {
              item: externalGroupParent._id,
              type: GroupType.externalUserGroup,
            },
          ],
        ),
      ).resolves.toBeUndefined();
    });

    it('Should accept a list that includes groups the user does not belong to as long as one of them is joined', async () => {
      await expect(
        pageGrantService.validateGrantedGroupsAssignableByUser(
          user2,
          Page.GRANT_USER_GROUP,
          [
            { item: groupChild._id, type: GroupType.userGroup },
            { item: groupParent._id, type: GroupType.userGroup },
          ],
        ),
      ).resolves.toBeUndefined();
    });

    it('Should reject a list that has no group the user belongs to', async () => {
      await expect(
        pageGrantService.validateGrantedGroupsAssignableByUser(
          user2,
          Page.GRANT_USER_GROUP,
          [
            { item: groupChild._id, type: GroupType.userGroup },
            { item: differentTreeGroup._id, type: GroupType.userGroup },
          ],
        ),
      ).rejects.toThrow(/does not belong to any of the granted groups/);
    });

    it('Should give the same verdicts from the synchronous variant when userRelatedGroups is passed in', async () => {
      const userRelatedGroups =
        await pageGrantService.getUserRelatedGroups(user2);

      expect(() =>
        pageGrantService.validateGrantedGroupsAssignableByUserSyncronously(
          userRelatedGroups,
          Page.GRANT_USER_GROUP,
          [{ item: groupParent._id, type: GroupType.userGroup }],
        ),
      ).not.toThrow();
      expect(() =>
        pageGrantService.validateGrantedGroupsAssignableByUserSyncronously(
          userRelatedGroups,
          Page.GRANT_USER_GROUP,
          [{ item: groupChild._id, type: GroupType.userGroup }],
        ),
      ).toThrow(/does not belong to any of the granted groups/);
      expect(() =>
        pageGrantService.validateGrantedGroupsAssignableByUserSyncronously(
          userRelatedGroups,
          Page.GRANT_USER_GROUP,
          [],
        ),
      ).toThrow(/must not be empty/);
    });
  });

  describe('Test for calcApplicableGrantData', () => {
    it('Only Public is Applicable in case of top page', async () => {
      const result = await pageGrantService.calcApplicableGrantData(
        rootPage,
        user1,
      );

      expect(result).toStrictEqual({
        [PageGrant.GRANT_PUBLIC]: null,
      });
    });

    // parent property of all private pages is null
    it('Any grant is allowed if parent is null', async () => {
      const userRelatedUserGroups =
        await UserGroupRelation.findAllGroupsForUser(user1);
      const userRelatedExternalUserGroups =
        await ExternalUserGroupRelation.findAllGroupsForUser(user1);
      const userRelatedGroups = [
        ...userRelatedUserGroups.map((group) => {
          return { type: GroupType.userGroup, item: group };
        }),
        ...userRelatedExternalUserGroups.map((group) => {
          return { type: GroupType.externalUserGroup, item: group };
        }),
      ];

      // OnlyMe
      const rootOnlyMePage = await Page.findOne({
        path: v4PageRootOnlyMePagePath,
      });
      const rootOnlyMePageRes = await pageGrantService.calcApplicableGrantData(
        rootOnlyMePage,
        user1,
      );
      expect(identifyApplicable(rootOnlyMePageRes)).toStrictEqual(
        identifyApplicable({
          [PageGrant.GRANT_PUBLIC]: null,
          [PageGrant.GRANT_RESTRICTED]: null,
          [PageGrant.GRANT_OWNER]: null,
          [PageGrant.GRANT_USER_GROUP]: { applicableGroups: userRelatedGroups },
        }),
      );

      // AnyoneWithTheLink
      const rootAnyoneWithTheLinkPage = await Page.findOne({
        path: v4PageRootAnyoneWithTheLinkPagePath,
      });
      const anyoneWithTheLinkRes =
        await pageGrantService.calcApplicableGrantData(
          rootAnyoneWithTheLinkPage,
          user1,
        );
      expect(identifyApplicable(anyoneWithTheLinkRes)).toStrictEqual(
        identifyApplicable({
          [PageGrant.GRANT_PUBLIC]: null,
          [PageGrant.GRANT_RESTRICTED]: null,
          [PageGrant.GRANT_OWNER]: null,
          [PageGrant.GRANT_USER_GROUP]: { applicableGroups: userRelatedGroups },
        }),
      );

      // OnlyInsideTheGroup
      const rootOnlyInsideTheGroupPage = await Page.findOne({
        path: v4PageRootOnlyInsideTheGroupPagePath,
      });
      const onlyInsideTheGroupRes =
        await pageGrantService.calcApplicableGrantData(
          rootOnlyInsideTheGroupPage,
          user1,
        );
      expect(identifyApplicable(onlyInsideTheGroupRes)).toStrictEqual(
        identifyApplicable({
          [PageGrant.GRANT_PUBLIC]: null,
          [PageGrant.GRANT_RESTRICTED]: null,
          [PageGrant.GRANT_OWNER]: null,
          [PageGrant.GRANT_USER_GROUP]: { applicableGroups: userRelatedGroups },
        }),
      );
    });

    it('Any grant is allowed if parent is public', async () => {
      const userRelatedUserGroups =
        await UserGroupRelation.findAllGroupsForUser(user1);
      const userRelatedExternalUserGroups =
        await ExternalUserGroupRelation.findAllGroupsForUser(user1);
      const userRelatedGroups = [
        ...userRelatedUserGroups.map((group) => {
          return { type: GroupType.userGroup, item: group };
        }),
        ...userRelatedExternalUserGroups.map((group) => {
          return { type: GroupType.externalUserGroup, item: group };
        }),
      ];

      // OnlyMe
      const publicOnlyMePage = await Page.findOne({
        path: pagePublicOnlyMePath,
      });
      const publicOnlyMeRes = await pageGrantService.calcApplicableGrantData(
        publicOnlyMePage,
        user1,
      );
      expect(identifyApplicable(publicOnlyMeRes)).toStrictEqual(
        identifyApplicable({
          [PageGrant.GRANT_PUBLIC]: null,
          [PageGrant.GRANT_RESTRICTED]: null,
          [PageGrant.GRANT_OWNER]: null,
          [PageGrant.GRANT_USER_GROUP]: { applicableGroups: userRelatedGroups },
        }),
      );

      // AnyoneWithTheLink
      const publicAnyoneWithTheLinkPage = await Page.findOne({
        path: pagePublicAnyoneWithTheLinkPath,
      });
      const publicAnyoneWithTheLinkRes =
        await pageGrantService.calcApplicableGrantData(
          publicAnyoneWithTheLinkPage,
          user1,
        );
      expect(identifyApplicable(publicAnyoneWithTheLinkRes)).toStrictEqual(
        identifyApplicable({
          [PageGrant.GRANT_PUBLIC]: null,
          [PageGrant.GRANT_RESTRICTED]: null,
          [PageGrant.GRANT_OWNER]: null,
          [PageGrant.GRANT_USER_GROUP]: { applicableGroups: userRelatedGroups },
        }),
      );

      // OnlyInsideTheGroup
      const publicOnlyInsideTheGroupPage = await Page.findOne({
        path: pagePublicOnlyInsideTheGroupPath,
      });
      const publicOnlyInsideTheGroupRes =
        await pageGrantService.calcApplicableGrantData(
          publicOnlyInsideTheGroupPage,
          user1,
        );
      expect(identifyApplicable(publicOnlyInsideTheGroupRes)).toStrictEqual(
        identifyApplicable({
          [PageGrant.GRANT_PUBLIC]: null,
          [PageGrant.GRANT_RESTRICTED]: null,
          [PageGrant.GRANT_OWNER]: null,
          [PageGrant.GRANT_USER_GROUP]: { applicableGroups: userRelatedGroups },
        }),
      );
    });

    it('Only "GRANT_OWNER" is allowed if the user is the parent page\'s grantUser', async () => {
      // Public
      const onlyMePublicPage = await Page.findOne({
        path: pageOnlyMePublicPath,
      });
      const onlyMePublicRes = await pageGrantService.calcApplicableGrantData(
        onlyMePublicPage,
        user1,
      );
      expect(onlyMePublicRes).toStrictEqual({
        [PageGrant.GRANT_RESTRICTED]: null,
        [PageGrant.GRANT_OWNER]: null,
      });

      // AnyoneWithTheLink
      const onlyMeAnyoneWithTheLinkPage = await Page.findOne({
        path: pageOnlyMeAnyoneWithTheLinkPath,
      });
      const onlyMeAnyoneWithTheLinkRes =
        await pageGrantService.calcApplicableGrantData(
          onlyMeAnyoneWithTheLinkPage,
          user1,
        );
      expect(onlyMeAnyoneWithTheLinkRes).toStrictEqual({
        [PageGrant.GRANT_RESTRICTED]: null,
        [PageGrant.GRANT_OWNER]: null,
      });

      // OnlyInsideTheGroup
      const publicOnlyInsideTheGroupPage = await Page.findOne({
        path: pageOnlyMeOnlyInsideTheGroupPath,
      });
      const publicOnlyInsideTheGroupRes =
        await pageGrantService.calcApplicableGrantData(
          publicOnlyInsideTheGroupPage,
          user1,
        );
      expect(publicOnlyInsideTheGroupRes).toStrictEqual({
        [PageGrant.GRANT_RESTRICTED]: null,
        [PageGrant.GRANT_OWNER]: null,
      });
    });

    it('"GRANT_OWNER" is not allowed if the user is not the parent page\'s grantUser', async () => {
      // Public
      const onlyMePublicPage = await Page.findOne({
        path: pageOnlyMePublicPath,
      });
      const onlyMePublicRes = await pageGrantService.calcApplicableGrantData(
        onlyMePublicPage,
        user2,
      );
      expect(onlyMePublicRes).toStrictEqual({
        [PageGrant.GRANT_RESTRICTED]: null,
      });

      // AnyoneWithTheLink
      const onlyMeAnyoneWithTheLinkPage = await Page.findOne({
        path: pageOnlyMeAnyoneWithTheLinkPath,
      });
      const onlyMeAnyoneWithTheLinkRes =
        await pageGrantService.calcApplicableGrantData(
          onlyMeAnyoneWithTheLinkPage,
          user2,
        );
      expect(onlyMeAnyoneWithTheLinkRes).toStrictEqual({
        [PageGrant.GRANT_RESTRICTED]: null,
      });

      // OnlyInsideTheGroup
      const publicOnlyInsideTheGroupPage = await Page.findOne({
        path: pageOnlyMeOnlyInsideTheGroupPath,
      });
      const publicOnlyInsideTheGroupRes =
        await pageGrantService.calcApplicableGrantData(
          publicOnlyInsideTheGroupPage,
          user2,
        );
      expect(publicOnlyInsideTheGroupRes).toStrictEqual({
        [PageGrant.GRANT_RESTRICTED]: null,
      });
    });

    it('"GRANT_USER_GROUP" is allowed if the parent\'s grant is GRANT_USER_GROUP and the user is included in the group', async () => {
      const userGroups =
        await UserGroupRelation.findGroupsWithDescendantsByGroupAndUser(
          groupParent,
          user1,
        );
      const externalUserGroups =
        await ExternalUserGroupRelation.findGroupsWithDescendantsByGroupAndUser(
          externalGroupParent,
          user1,
        );
      const applicableGroups = [
        ...userGroups.map((group) => {
          return { type: GroupType.userGroup, item: group };
        }),
        ...externalUserGroups.map((group) => {
          return { type: GroupType.externalUserGroup, item: group };
        }),
      ];

      // Prisma result rows materialize their `_id` alias lazily, so two rows of the same group
      // are not structurally equal; compare the applicable groups by identity instead.
      const identify = (groups: typeof applicableGroups | undefined) =>
        groups?.map((group) => ({
          type: group.type,
          id: String(group.item._id),
        }));
      const expectApplicableToTheGroup = (res: Record<string, unknown>) => {
        const userGroupData = res[PageGrant.GRANT_USER_GROUP] as
          | { applicableGroups?: typeof applicableGroups }
          | undefined;
        expect({
          ...res,
          [PageGrant.GRANT_USER_GROUP]: identify(
            userGroupData?.applicableGroups,
          ),
        }).toStrictEqual({
          [PageGrant.GRANT_RESTRICTED]: null,
          [PageGrant.GRANT_OWNER]: null,
          [PageGrant.GRANT_USER_GROUP]: identify(applicableGroups),
        });
      };

      // Public
      const onlyInsideGroupPublicPage = await Page.findOne({
        path: pageOnlyInsideTheGroupPublicPath,
      });
      const onlyInsideGroupPublicRes =
        await pageGrantService.calcApplicableGrantData(
          onlyInsideGroupPublicPage,
          user1,
        );
      expectApplicableToTheGroup(onlyInsideGroupPublicRes);

      // OnlyMe
      const onlyInsideTheGroupOnlyMePage = await Page.findOne({
        path: pageOnlyInsideTheGroupOnlyMePath,
      });
      const onlyInsideTheGroupOnlyMeRes =
        await pageGrantService.calcApplicableGrantData(
          onlyInsideTheGroupOnlyMePage,
          user1,
        );
      expectApplicableToTheGroup(onlyInsideTheGroupOnlyMeRes);

      // AnyoneWithTheLink
      const onlyInsideTheGroupAnyoneWithTheLinkPage = await Page.findOne({
        path: pageOnlyInsideTheGroupAnyoneWithTheLinkPath,
      });
      const onlyInsideTheGroupAnyoneWithTheLinkRes =
        await pageGrantService.calcApplicableGrantData(
          onlyInsideTheGroupAnyoneWithTheLinkPage,
          user1,
        );
      expectApplicableToTheGroup(onlyInsideTheGroupAnyoneWithTheLinkRes);
    });
  });

  describe('calcApplicableGrantData with a group and its child both granted', () => {
    it('lists each applicable group once', async () => {
      const parentPage = await Page.create({
        path: '/ParentAndChildGroups',
        grant: Page.GRANT_USER_GROUP,
        grantedGroups: [
          { item: groupParent._id, type: GroupType.userGroup },
          { item: groupChild._id, type: GroupType.userGroup },
          { item: externalGroupParent._id, type: GroupType.externalUserGroup },
          { item: externalGroupChild._id, type: GroupType.externalUserGroup },
        ],
        parent: rootPage._id,
      });

      const result = await pageGrantService.calcApplicableGrantData(
        { path: `${parentPage.path}/child`, parent: parentPage._id },
        user1,
      );

      expect(
        result[PageGrant.GRANT_USER_GROUP]?.applicableGroups
          ?.map((group) => String(group.item._id))
          .sort(),
      ).toStrictEqual(
        [groupParent, groupChild, externalGroupParent, externalGroupChild]
          .map((group) => String(group._id))
          .sort(),
      );
    });
  });

  describe('calcApplicableGrantData with a group and its child both granted', () => {
    it('lists each applicable group once', async () => {
      const parentPage = await Page.create({
        path: '/ParentAndChildGroups',
        grant: Page.GRANT_USER_GROUP,
        grantedGroups: [
          { item: groupParent._id, type: GroupType.userGroup },
          { item: groupChild._id, type: GroupType.userGroup },
          { item: externalGroupParent._id, type: GroupType.externalUserGroup },
          { item: externalGroupChild._id, type: GroupType.externalUserGroup },
        ],
        parent: rootPage._id,
      });

      const result = await pageGrantService.calcApplicableGrantData(
        { path: `${parentPage.path}/child`, parent: parentPage._id },
        user1,
      );

      expect(
        result[PageGrant.GRANT_USER_GROUP]?.applicableGroups?.map((group) =>
          String(group.item._id),
        ),
      ).toStrictEqual(
        [groupParent, groupChild, externalGroupParent, externalGroupChild].map(
          (group) => String(group._id),
        ),
      );
    });
  });

  describe('Test for getPageGroupGrantData', () => {
    it('return expected group grant data', async () => {
      const groupGrantDataTestChildPage = await Page.findOne({
        path: groupGrantDataTestChildPagePath,
      });
      assert(groupGrantDataTestChildPage != null);
      const result = await pageGrantService.getPageGroupGrantData(
        groupGrantDataTestChildPage,
        user3,
      );
      expect(result).toStrictEqual({
        userRelatedGroups: [
          {
            id: groupGrantDataTestExternalUserGroupId.toString(),
            name: 'groupGrantDataTestExternalGroup',
            type: GroupType.externalUserGroup,
            provider: ExternalGroupProviderType.ldap,
            status: UserGroupPageGrantStatus.notGranted,
          },
          {
            id: groupGrantDataTestChildUserGroupId.toString(),
            name: 'groupGrantDataTestChildGroup',
            type: GroupType.userGroup,
            provider: undefined,
            status: UserGroupPageGrantStatus.isGranted,
          },
          {
            id: groupGrantDataTestParentUserGroupId.toString(),
            name: 'groupGrantDataTestParentGroup',
            type: GroupType.userGroup,
            provider: undefined,
            status: UserGroupPageGrantStatus.cannotGrant,
          },
        ],
        nonUserRelatedGrantedGroups: [
          {
            id: groupGrantDataTestExternalUserGroupId2.toString(),
            name: 'groupGrantDataTestExternalGroup2',
            type: GroupType.externalUserGroup,
            provider: ExternalGroupProviderType.ldap,
          },
        ],
      });
    });

    it('return empty arrays when page is root', async () => {
      const result = await pageGrantService.getPageGroupGrantData(
        rootPage,
        user1,
      );
      expect(result).toStrictEqual({
        userRelatedGroups: [],
        nonUserRelatedGrantedGroups: [],
      });
    });
  });
});
