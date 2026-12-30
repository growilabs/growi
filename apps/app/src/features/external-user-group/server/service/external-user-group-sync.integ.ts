import type { IPage, IUserHasId } from '@growi/core';
import mongoose, { Types } from 'mongoose';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { mock } from 'vitest-mock-extended';

import { getInstance } from '^/test/setup/crowi';

import type { ExternalUserGroupRow } from '~/features/external-user-group/server/models/external-user-group';
import { SocketEventName } from '~/interfaces/websocket';
import type Crowi from '~/server/crowi';
import type { PageModel } from '~/server/models/page';
import PageOperation from '~/server/models/page-operation';
import { configManager } from '~/server/service/config-manager';
import instanciateExternalAccountService from '~/server/service/external-account';
import type PassportService from '~/server/service/passport';
import type { S2sMessagingService } from '~/server/service/s2s-messaging/base';
import { prisma } from '~/utils/prisma';

import type {
  ExternalUserGroupTreeNode,
  IExternalUserGroup,
} from '../../interfaces/external-user-group';
import { ExternalGroupProviderType } from '../../interfaces/external-user-group';
import ExternalUserGroupRelation from '../models/external-user-group-relation';
import ExternalUserGroupSyncService from './external-user-group-sync';

// dummy class to implement generateExternalUserGroupTrees which returns test data
class TestExternalUserGroupSyncService extends ExternalUserGroupSyncService {
  constructor(s2sMessagingService, socketIoService) {
    super('ldap', s2sMessagingService, socketIoService);
    this.authProviderType = ExternalGroupProviderType.ldap;
  }

  async generateExternalUserGroupTrees(): Promise<ExternalUserGroupTreeNode[]> {
    const childNode: ExternalUserGroupTreeNode = {
      id: 'cn=childGroup,ou=groups,dc=example,dc=org',
      userInfos: [
        {
          id: 'childGroupUser',
          username: 'childGroupUser',
          name: 'Child Group User',
          email: 'user@childgroup.com',
        },
      ],
      childGroupNodes: [],
      name: 'childGroup',
      description: 'this is a child group',
    };
    const parentNode: ExternalUserGroupTreeNode = {
      id: 'cn=parentGroup,ou=groups,dc=example,dc=org',
      userInfos: [
        {
          id: 'parentGroupUser',
          username: 'parentGroupUser',
          email: 'user@parentgroup.com',
        },
      ],
      childGroupNodes: [childNode],
      name: 'parentGroup',
      description: 'this is a parent group',
    };
    const grandParentNode: ExternalUserGroupTreeNode = {
      id: 'cn=grandParentGroup,ou=groups,dc=example,dc=org',
      userInfos: [
        {
          id: 'grandParentGroupUser',
          username: 'grandParentGroupUser',
          name: 'Grand Parent Group User',
        },
      ],
      childGroupNodes: [parentNode],
      name: 'grandParentGroup',
      description: 'this is a grand parent group',
    };

    const previouslySyncedNode: ExternalUserGroupTreeNode = {
      id: 'cn=previouslySyncedGroup,ou=groups,dc=example,dc=org',
      userInfos: [
        {
          id: 'previouslySyncedGroupUser',
          username: 'previouslySyncedGroupUser',
          name: 'Root Group User',
          email: 'user@previouslySyncedgroup.com',
        },
      ],
      childGroupNodes: [],
      name: 'previouslySyncedGroup',
      description: 'this is a previouslySynced group',
    };

    return [grandParentNode, previouslySyncedNode];
  }
}

const checkGroup = (
  group: ExternalUserGroupRow,
  expected: Omit<IExternalUserGroup, 'createdAt' | 'parent'> & {
    parentId: string | null;
  },
) => {
  const actual = {
    name: group.name,
    parentId: group.parentId,
    description: group.description,
    externalId: group.externalId,
    provider: group.provider,
  };
  expect(actual).toStrictEqual(expected);
};

const checkSync = async (autoGenerateUserOnGroupSync = true) => {
  const grandParentGroup = await prisma.externalusergroups.findFirst({
    where: { name: 'grandParentGroup' },
  });
  expect(grandParentGroup).not.toBeNull();
  checkGroup(grandParentGroup!, {
    externalId: 'cn=grandParentGroup,ou=groups,dc=example,dc=org',
    name: 'grandParentGroup',
    description: 'this is a grand parent group',
    provider: 'ldap',
    parentId: null,
  });

  const parentGroup = await prisma.externalusergroups.findFirst({
    where: { name: 'parentGroup' },
  });
  expect(parentGroup).not.toBeNull();
  checkGroup(parentGroup!, {
    externalId: 'cn=parentGroup,ou=groups,dc=example,dc=org',
    name: 'parentGroup',
    description: 'this is a parent group',
    provider: 'ldap',
    parentId: grandParentGroup!._id,
  });

  const childGroup = await prisma.externalusergroups.findFirst({
    where: { name: 'childGroup' },
  });
  expect(childGroup).not.toBeNull();
  checkGroup(childGroup!, {
    externalId: 'cn=childGroup,ou=groups,dc=example,dc=org',
    name: 'childGroup',
    description: 'this is a child group',
    provider: 'ldap',
    parentId: parentGroup!._id,
  });

  const previouslySyncedGroup = await prisma.externalusergroups.findFirst({
    where: { name: 'previouslySyncedGroup' },
  });
  expect(previouslySyncedGroup).not.toBeNull();
  checkGroup(previouslySyncedGroup!, {
    externalId: 'cn=previouslySyncedGroup,ou=groups,dc=example,dc=org',
    name: 'previouslySyncedGroup',
    description: 'this is a previouslySynced group',
    provider: 'ldap',
    parentId: null,
  });

  const grandParentGroupRelations = await ExternalUserGroupRelation.find({
    relatedGroup: grandParentGroup!._id,
  });
  const parentGroupRelations = await ExternalUserGroupRelation.find({
    relatedGroup: parentGroup!._id,
  });
  const childGroupRelations = await ExternalUserGroupRelation.find({
    relatedGroup: childGroup!._id,
  });
  const previouslySyncedGroupRelations = await ExternalUserGroupRelation.find({
    relatedGroup: previouslySyncedGroup!._id,
  });

  if (autoGenerateUserOnGroupSync) {
    expect(grandParentGroupRelations.length).toBe(3);
    const populatedGrandParentGroupRelations = await Promise.all(
      grandParentGroupRelations.map((relation) => {
        return relation.populate<{ relatedUser: IUserHasId }>('relatedUser');
      }),
    );
    expect(populatedGrandParentGroupRelations[0].relatedUser.username).toBe(
      'grandParentGroupUser',
    );
    expect(populatedGrandParentGroupRelations[1].relatedUser.username).toBe(
      'parentGroupUser',
    );
    expect(populatedGrandParentGroupRelations[2].relatedUser.username).toBe(
      'childGroupUser',
    );

    expect(parentGroupRelations.length).toBe(2);
    const populatedParentGroupRelations = await Promise.all(
      parentGroupRelations.map((relation) => {
        return relation.populate<{ relatedUser: IUserHasId }>('relatedUser');
      }),
    );
    expect(populatedParentGroupRelations[0].relatedUser.username).toBe(
      'parentGroupUser',
    );
    expect(populatedParentGroupRelations[1].relatedUser.username).toBe(
      'childGroupUser',
    );

    expect(childGroupRelations.length).toBe(1);
    const childGroupUser = (
      await childGroupRelations[0].populate<{ relatedUser: IUserHasId }>(
        'relatedUser',
      )
    )?.relatedUser;
    expect(childGroupUser?.username).toBe('childGroupUser');

    expect(previouslySyncedGroupRelations.length).toBe(1);
    const previouslySyncedGroupUser = (
      await previouslySyncedGroupRelations[0].populate<{
        relatedUser: IUserHasId;
      }>('relatedUser')
    )?.relatedUser;
    expect(previouslySyncedGroupUser?.username).toBe(
      'previouslySyncedGroupUser',
    );

    const userPages = await mongoose.model<IPage>('Page').find({
      path: {
        $in: [
          '/user/childGroupUser',
          '/user/parentGroupUser',
          '/user/grandParentGroupUser',
          '/user/previouslySyncedGroupUser',
        ],
      },
    });
    expect(userPages.length).toBe(4);
  } else {
    expect(grandParentGroupRelations.length).toBe(0);
    expect(parentGroupRelations.length).toBe(0);
    expect(childGroupRelations.length).toBe(0);
    expect(previouslySyncedGroupRelations.length).toBe(0);
  }
};

describe('ExternalUserGroupSyncService.syncExternalUserGroups', () => {
  let testService: TestExternalUserGroupSyncService;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let Page: PageModel;
  let rootPageId: Types.ObjectId;
  let userPageId: Types.ObjectId;

  beforeAll(async () => {
    // Initialize configManager
    const s2sMessagingServiceMock = mock<S2sMessagingService>();
    configManager.setS2sMessagingService(s2sMessagingServiceMock);
    await configManager.loadConfigs();

    const crowi: Crowi = await getInstance();

    // Initialize models with crowi mock
    const pageModule = await import('~/server/models/page');
    Page = pageModule.default(crowi);

    const userModule = await import('~/server/models/user/index');
    userModule.default(crowi);

    // Initialize services with mocked PassportService
    await configManager.updateConfig('app:isV5Compatible', true);

    // Create PassportService mock with required methods for externalAccountService
    const passportServiceMock = mock<PassportService>({
      isSameUsernameTreatedAsIdenticalUser: vi.fn().mockReturnValue(false),
      isSameEmailTreatedAsIdenticalUser: vi.fn().mockReturnValue(false),
    });
    instanciateExternalAccountService(passportServiceMock);

    // Create root page and /user page for user homepage creation to work
    rootPageId = new Types.ObjectId();
    userPageId = new Types.ObjectId();

    // Check if root page already exists
    const existingRootPage = await Page.findOne({ path: '/' });
    if (existingRootPage == null) {
      await Page.insertMany([
        {
          _id: rootPageId,
          path: '/',
          grant: Page.GRANT_PUBLIC,
        },
      ]);
    } else {
      rootPageId = existingRootPage._id;
    }

    // Check if /user page already exists
    const existingUserPage = await Page.findOne({ path: '/user' });
    if (existingUserPage == null) {
      await Page.insertMany([
        {
          _id: userPageId,
          path: '/user',
          grant: Page.GRANT_PUBLIC,
          parent: rootPageId,
          isEmpty: true,
        },
      ]);
    } else {
      userPageId = existingUserPage._id;
    }
  });

  beforeEach(async () => {
    // Create new testService instance for each test to reset syncStatus
    testService = new TestExternalUserGroupSyncService(null, null);

    await prisma.externalusergroups.create({
      data: {
        name: 'nameBeforeEdit',
        description: 'this is a description before edit',
        externalId: 'cn=previouslySyncedGroup,ou=groups,dc=example,dc=org',
        provider: 'ldap',
      },
    });
  });

  afterEach(async () => {
    // pageService.create leaves its sub-operation running after it resolves;
    // let it finish so it does not overlap the next test or outlive the DB
    // connection.
    await vi.waitFor(async () => {
      expect(
        await PageOperation.countDocuments({
          fromPath: {
            $in: [
              '/user/childGroupUser',
              '/user/parentGroupUser',
              '/user/grandParentGroupUser',
              '/user/previouslySyncedGroupUser',
            ],
          },
        }),
      ).toBe(0);
    }, 5000);

    await prisma.externalusergroups.deleteMany();
    await ExternalUserGroupRelation.deleteMany();
    await mongoose.model('User').deleteMany({
      username: {
        $in: [
          'childGroupUser',
          'parentGroupUser',
          'grandParentGroupUser',
          'previouslySyncedGroupUser',
          'nonExistentGroupUser',
        ],
      },
    });
    await prisma.externalaccounts.deleteMany({
      where: {
        accountId: {
          in: [
            'childGroupUser',
            'parentGroupUser',
            'grandParentGroupUser',
            'previouslySyncedGroupUser',
          ],
        },
      },
    });
    await mongoose.model('Page').deleteMany({
      path: {
        $in: [
          '/user/childGroupUser',
          '/user/parentGroupUser',
          '/user/grandParentGroupUser',
          '/user/previouslySyncedGroupUser',
        ],
      },
    });
  });

  describe('When autoGenerateUserOnGroupSync is true', () => {
    const configParams = {
      'external-user-group:ldap:autoGenerateUserOnGroupSync': true,
      'external-user-group:ldap:preserveDeletedGroups': false,
    };

    beforeEach(async () => {
      await configManager.updateConfigs(configParams);
    });

    it('syncs groups with new users', async () => {
      await testService.syncExternalUserGroups();
      await checkSync();
    });
  });

  describe('When autoGenerateUserOnGroupSync is false', () => {
    const configParams = {
      'external-user-group:ldap:autoGenerateUserOnGroupSync': false,
      'external-user-group:ldap:preserveDeletedGroups': true,
    };

    beforeEach(async () => {
      await configManager.updateConfigs(configParams);
    });

    it('syncs groups without new users', async () => {
      await testService.syncExternalUserGroups();
      await checkSync(false);
    });
  });

  describe('When preserveDeletedGroups is false', () => {
    const configParams = {
      'external-user-group:ldap:autoGenerateUserOnGroupSync': true,
      'external-user-group:ldap:preserveDeletedGroups': false,
    };

    beforeEach(async () => {
      await configManager.updateConfigs(configParams);

      const groupId = new Types.ObjectId();
      const userId = new Types.ObjectId();

      await prisma.externalusergroups.create({
        data: {
          id: groupId.toString(),
          name: 'non existent group',
          externalId: 'cn=nonExistentGroup,ou=groups,dc=example,dc=org',
          provider: 'ldap',
        },
      });
      // a stale child of the stale group: both must be deleted in one sync
      await prisma.externalusergroups.create({
        data: {
          name: 'non existent child group',
          externalId: 'cn=nonExistentChildGroup,ou=groups,dc=example,dc=org',
          provider: 'ldap',
          parentId: groupId.toString(),
        },
      });
      await mongoose
        .model('User')
        .create({ _id: userId, username: 'nonExistentGroupUser' });
      await ExternalUserGroupRelation.create({
        relatedUser: userId,
        relatedGroup: groupId,
      });
    });

    it('syncs groups and deletes groups that do not exist externally', async () => {
      await testService.syncExternalUserGroups();
      await checkSync();
      expect(await prisma.externalusergroups.count()).toBe(4);
      expect(await ExternalUserGroupRelation.countDocuments()).toBe(7);
    });

    it('deletes a stale group together with its stale children', async () => {
      await testService.syncExternalUserGroups();

      const staleGroups = await prisma.externalusergroups.findMany({
        where: {
          name: { in: ['non existent group', 'non existent child group'] },
        },
      });
      expect(staleGroups).toHaveLength(0);
    });

    it('fails without deleting anything when no groups are fetched', async () => {
      const emit = vi.fn();
      const service = new TestExternalUserGroupSyncService(null, {
        getAdminSocket: () => ({ emit }),
      });
      vi.spyOn(service, 'generateExternalUserGroupTrees').mockResolvedValue([]);
      const groupCount = await prisma.externalusergroups.count();
      const relationCount = await ExternalUserGroupRelation.countDocuments();

      await service.syncExternalUserGroups();

      expect(await prisma.externalusergroups.count()).toBe(groupCount);
      expect(await ExternalUserGroupRelation.countDocuments()).toBe(
        relationCount,
      );
      const { GroupSyncFailed, GroupSyncCompleted } =
        SocketEventName.externalUserGroup.ldap;
      expect(emit).toHaveBeenCalledWith(GroupSyncFailed);
      expect(emit).not.toHaveBeenCalledWith(GroupSyncCompleted);
    });
  });
});
