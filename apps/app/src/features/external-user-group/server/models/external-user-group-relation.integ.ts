import mongoose from 'mongoose';

import { prisma } from '~/utils/prisma';

import ExternalUserGroupRelation from './external-user-group-relation';

// TODO: use actual user model after ~/server/models/user.js becomes importable in vitest
// ref: https://github.com/vitest-dev/vitest/issues/846
const userSchema = new mongoose.Schema(
  {
    name: { type: String },
    username: { type: String, required: true, unique: true },
    email: { type: String, unique: true, sparse: true },
  },
  {
    timestamps: true,
  },
);
const User = mongoose.model('User', userSchema);

describe('ExternalUserGroupRelation model', () => {
  // biome-ignore lint/suspicious/noImplicitAnyLet: ignore
  let user1;
  const userId1 = new mongoose.Types.ObjectId();

  // biome-ignore lint/suspicious/noImplicitAnyLet: ignore
  let user2;
  const userId2 = new mongoose.Types.ObjectId();

  const groupId1 = new mongoose.Types.ObjectId();
  const groupId2 = new mongoose.Types.ObjectId();
  const groupId3 = new mongoose.Types.ObjectId();

  beforeAll(async () => {
    user1 = await User.create({
      _id: userId1,
      name: 'user1',
      username: 'user1',
      email: 'user1@example.com',
    });

    user2 = await User.create({
      _id: userId2,
      name: 'user2',
      username: 'user2',
      email: 'user2@example.com',
    });

    await prisma.externalusergroups.createMany({
      data: [
        {
          id: groupId1.toString(),
          name: 'test group 1',
          externalId: 'testExternalId',
          provider: 'testProvider',
        },
        {
          id: groupId2.toString(),
          name: 'test group 2',
          externalId: 'testExternalId2',
          provider: 'testProvider',
        },
        {
          id: groupId3.toString(),
          name: 'test group 3',
          externalId: 'testExternalId3',
          provider: 'testProvider',
        },
      ],
    });
  });

  afterEach(async () => {
    await ExternalUserGroupRelation.deleteMany();
  });

  describe('createRelations', () => {
    it('creates relation for user', async () => {
      await ExternalUserGroupRelation.createRelations(
        [groupId1, groupId2],
        user1,
      );
      const relations = await ExternalUserGroupRelation.find();
      const idCombinations = relations.map((relation) => {
        return [relation.relatedGroup, relation.relatedUser];
      });
      expect(idCombinations).toStrictEqual([
        [groupId1, userId1],
        [groupId2, userId1],
      ]);
    });
  });

  describe('removeAllInvalidRelations', () => {
    beforeAll(async () => {
      const nonExistentGroupId1 = new mongoose.Types.ObjectId();
      const nonExistentGroupId2 = new mongoose.Types.ObjectId();
      await ExternalUserGroupRelation.createRelations(
        [nonExistentGroupId1, nonExistentGroupId2],
        user1,
      );
    });

    it('removes invalid relations', async () => {
      const relationsBeforeRemoval = await ExternalUserGroupRelation.find();
      expect(relationsBeforeRemoval.length).not.toBe(0);

      await ExternalUserGroupRelation.removeAllInvalidRelations();

      const relationsAfterRemoval = await ExternalUserGroupRelation.find();
      expect(relationsAfterRemoval.length).toBe(0);
    });
  });

  describe('findAllUserIdsForUserGroups', () => {
    beforeAll(async () => {
      await ExternalUserGroupRelation.createRelations(
        [groupId1, groupId2],
        user1,
      );
      await ExternalUserGroupRelation.create({
        relatedGroup: groupId3,
        relatedUser: user2._id,
      });
    });

    it('finds all unique user ids for specified user groups', async () => {
      const userIds =
        await ExternalUserGroupRelation.findAllUserIdsForUserGroups([
          groupId1,
          groupId2,
          groupId3,
        ]);
      expect(userIds).toStrictEqual([userId1.toString(), user2._id.toString()]);
    });
  });

  describe('findAllUserGroupIdsRelatedToUser', () => {
    beforeAll(async () => {
      await ExternalUserGroupRelation.createRelations(
        [groupId1, groupId2],
        user1,
      );
      await ExternalUserGroupRelation.create({
        relatedGroup: groupId3,
        relatedUser: user2._id,
      });
    });

    it('finds all group ids related to user', async () => {
      const groupIds =
        await ExternalUserGroupRelation.findAllUserGroupIdsRelatedToUser(user1);
      expect(groupIds).toStrictEqual([groupId1, groupId2]);

      const groupIds2 =
        await ExternalUserGroupRelation.findAllUserGroupIdsRelatedToUser(user2);
      expect(groupIds2).toStrictEqual([groupId3]);
    });
  });

  describe('findAllGroupsForUser', () => {
    beforeAll(async () => {
      await ExternalUserGroupRelation.createRelations(
        [groupId1, groupId2],
        user1,
      );
      await ExternalUserGroupRelation.create({
        relatedGroup: groupId3,
        relatedUser: user2._id,
      });
    });

    it('finds all groups related to user', async () => {
      const groups =
        await ExternalUserGroupRelation.findAllGroupsForUser(user1);
      const groupIds = groups.map((group) => group._id);
      expect(groupIds).toStrictEqual([groupId1, groupId2].map(String));
      expect(groups.map((group) => group.id)).toStrictEqual(groupIds);

      const groups2 =
        await ExternalUserGroupRelation.findAllGroupsForUser(user2);
      const groupIds2 = groups2.map((group) => group._id);
      expect(groupIds2).toStrictEqual([String(groupId3)]);
    });
  });

  describe('findGroupsWithDescendantsByGroupAndUser', () => {
    const rootId = new mongoose.Types.ObjectId();
    const memberChildId = new mongoose.Types.ObjectId();
    const nonMemberChildId = new mongoose.Types.ObjectId();
    const memberGrandChildId = new mongoose.Types.ObjectId();
    const otherRootId = new mongoose.Types.ObjectId();

    beforeAll(async () => {
      await prisma.externalusergroups.createMany({
        data: [
          {
            id: rootId.toString(),
            name: 'desc root',
            externalId: 'descRoot',
            provider: 'testProvider',
          },
          {
            id: memberChildId.toString(),
            name: 'desc member child',
            externalId: 'descMemberChild',
            provider: 'testProvider',
            parentId: rootId.toString(),
          },
          {
            id: nonMemberChildId.toString(),
            name: 'desc non-member child',
            externalId: 'descNonMemberChild',
            provider: 'testProvider',
            parentId: rootId.toString(),
          },
          {
            id: memberGrandChildId.toString(),
            name: 'desc member grand child',
            externalId: 'descMemberGrandChild',
            provider: 'testProvider',
            parentId: memberChildId.toString(),
          },
          {
            id: otherRootId.toString(),
            name: 'desc other root',
            externalId: 'descOtherRoot',
            provider: 'testProvider',
          },
        ],
      });
    });

    // beforeEach, because the file-level afterEach deletes every relation
    beforeEach(async () => {
      await ExternalUserGroupRelation.createRelations(
        [rootId, memberChildId, memberGrandChildId, otherRootId],
        user1,
      );
    });

    afterAll(async () => {
      const where = {
        id: {
          in: [
            rootId,
            memberChildId,
            nonMemberChildId,
            memberGrandChildId,
            otherRootId,
          ].map(String),
        },
      };
      // Prisma refuses to delete a group that is still referenced as a parent
      await prisma.externalusergroups.updateMany({
        where,
        data: { parentId: null },
      });
      await prisma.externalusergroups.deleteMany({ where });
    });

    it('returns the group and the descendants that the user belongs to', async () => {
      const root = await prisma.externalusergroups.findUniqueOrThrow({
        where: { id: rootId.toString() },
      });

      const groups =
        await ExternalUserGroupRelation.findGroupsWithDescendantsByGroupAndUser(
          root,
          user1,
        );

      expect(groups.map((g) => g._id.toString())).toStrictEqual([
        rootId.toString(),
        memberChildId.toString(),
        memberGrandChildId.toString(),
      ]);
    });

    it('returns only the group when the user belongs to none of its descendants', async () => {
      const root = await prisma.externalusergroups.findUniqueOrThrow({
        where: { id: rootId.toString() },
      });

      const groups =
        await ExternalUserGroupRelation.findGroupsWithDescendantsByGroupAndUser(
          root,
          user2,
        );

      expect(groups.map((g) => g._id.toString())).toStrictEqual([
        rootId.toString(),
      ]);
    });
  });

  describe('findGroupsWithDescendantsByGroupAndUser', () => {
    const rootId = new mongoose.Types.ObjectId();
    const memberChildId = new mongoose.Types.ObjectId();
    const nonMemberChildId = new mongoose.Types.ObjectId();
    const memberGrandChildId = new mongoose.Types.ObjectId();
    const otherRootId = new mongoose.Types.ObjectId();

    beforeAll(async () => {
      await ExternalUserGroup.insertMany([
        {
          _id: rootId,
          name: 'desc root',
          externalId: 'descRoot',
          provider: 'testProvider',
        },
        {
          _id: memberChildId,
          name: 'desc member child',
          externalId: 'descMemberChild',
          provider: 'testProvider',
          parent: rootId,
        },
        {
          _id: nonMemberChildId,
          name: 'desc non-member child',
          externalId: 'descNonMemberChild',
          provider: 'testProvider',
          parent: rootId,
        },
        {
          _id: memberGrandChildId,
          name: 'desc member grand child',
          externalId: 'descMemberGrandChild',
          provider: 'testProvider',
          parent: memberChildId,
        },
        {
          _id: otherRootId,
          name: 'desc other root',
          externalId: 'descOtherRoot',
          provider: 'testProvider',
        },
      ]);
    });

    // beforeEach, because the file-level afterEach deletes every relation
    beforeEach(async () => {
      await ExternalUserGroupRelation.createRelations(
        [rootId, memberChildId, memberGrandChildId, otherRootId],
        user1,
      );
    });

    afterAll(async () => {
      await ExternalUserGroup.deleteMany({
        _id: {
          $in: [
            rootId,
            memberChildId,
            nonMemberChildId,
            memberGrandChildId,
            otherRootId,
          ],
        },
      });
    });

    it('returns the group and the descendants that the user belongs to', async () => {
      const root = await ExternalUserGroup.findById(rootId);
      assert(root != null);

      const groups =
        await ExternalUserGroupRelation.findGroupsWithDescendantsByGroupAndUser(
          root,
          user1,
        );

      expect(groups.map((g) => g._id.toString())).toStrictEqual([
        rootId.toString(),
        memberChildId.toString(),
        memberGrandChildId.toString(),
      ]);
    });

    it('returns only the group when the user belongs to none of its descendants', async () => {
      const root = await ExternalUserGroup.findById(rootId);
      assert(root != null);

      const groups =
        await ExternalUserGroupRelation.findGroupsWithDescendantsByGroupAndUser(
          root,
          user2,
        );

      expect(groups.map((g) => g._id.toString())).toStrictEqual([
        rootId.toString(),
      ]);
    });
  });
});
