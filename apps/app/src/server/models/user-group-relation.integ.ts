import mongoose from 'mongoose';

import UserGroup from './user-group';
import UserGroupRelation from './user-group-relation';

describe('UserGroupRelation model', () => {
  describe('findGroupsWithDescendantsByGroupAndUser', () => {
    const userId = new mongoose.Types.ObjectId();
    const otherUserId = new mongoose.Types.ObjectId();
    const rootId = new mongoose.Types.ObjectId();
    const memberChildId = new mongoose.Types.ObjectId();
    const nonMemberChildId = new mongoose.Types.ObjectId();
    const memberGrandChildId = new mongoose.Types.ObjectId();
    const groupIds = [
      rootId,
      memberChildId,
      nonMemberChildId,
      memberGrandChildId,
    ];

    beforeAll(async () => {
      await UserGroup.insertMany([
        { _id: rootId, name: 'desc root' },
        { _id: memberChildId, name: 'desc member child', parent: rootId },
        {
          _id: nonMemberChildId,
          name: 'desc non-member child',
          parent: rootId,
        },
        {
          _id: memberGrandChildId,
          name: 'desc member grand child',
          parent: memberChildId,
        },
      ]);
      await UserGroupRelation.insertMany(
        [rootId, memberChildId, memberGrandChildId].map((relatedGroup) => ({
          relatedGroup,
          relatedUser: userId,
        })),
      );
    });

    afterAll(async () => {
      await UserGroupRelation.deleteMany({ relatedGroup: { $in: groupIds } });
      await UserGroup.deleteMany({ _id: { $in: groupIds } });
    });

    it('returns the group and the descendants that the user belongs to', async () => {
      const root = await UserGroup.findById(rootId);
      assert(root != null);

      const groups =
        await UserGroupRelation.findGroupsWithDescendantsByGroupAndUser(root, {
          _id: userId,
        });

      expect(groups.map((g) => g._id.toString())).toStrictEqual([
        rootId.toString(),
        memberChildId.toString(),
        memberGrandChildId.toString(),
      ]);
    });

    it('returns only the group when the user belongs to none of its descendants', async () => {
      const root = await UserGroup.findById(rootId);
      assert(root != null);

      const groups =
        await UserGroupRelation.findGroupsWithDescendantsByGroupAndUser(root, {
          _id: otherUserId,
        });

      expect(groups.map((g) => g._id.toString())).toStrictEqual([
        rootId.toString(),
      ]);
    });

    it('returns each group once when a relation is stored twice', async () => {
      await UserGroupRelation.create({
        relatedGroup: memberChildId,
        relatedUser: userId,
      });
      const root = await UserGroup.findById(rootId);
      assert(root != null);

      const groups =
        await UserGroupRelation.findGroupsWithDescendantsByGroupAndUser(root, {
          _id: userId,
        });

      expect(groups.map((g) => g._id.toString())).toStrictEqual([
        rootId.toString(),
        memberChildId.toString(),
        memberGrandChildId.toString(),
      ]);
    });

    it('stops when the parent relationships form a cycle', async () => {
      await UserGroup.updateOne({ _id: rootId }, { parent: memberChildId });
      const root = await UserGroup.findById(rootId);
      assert(root != null);

      const groups =
        await UserGroupRelation.findGroupsWithDescendantsByGroupAndUser(root, {
          _id: userId,
        });

      expect(groups.map((g) => g._id.toString())).toStrictEqual([
        rootId.toString(),
        memberChildId.toString(),
        memberGrandChildId.toString(),
      ]);
    });
  });
});
