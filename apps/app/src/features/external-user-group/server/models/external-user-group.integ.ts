import mongoose from 'mongoose';

import { ExternalGroupProviderType } from '~/features/external-user-group/interfaces/external-user-group';
import { deleteGroupsLeafFirst } from '~/server/service/user-group/delete-groups-leaf-first';
import { prisma } from '~/utils/prisma';

const provider = ExternalGroupProviderType.ldap;

const objectId = () => new mongoose.Types.ObjectId().toString();

describe('ExternalUserGroup model', () => {
  afterEach(async () => {
    await deleteGroupsLeafFirst(
      prisma.externalusergroups,
      await prisma.externalusergroups.findMany(),
    );
  });

  describe('findAndUpdateOrCreateGroup', () => {
    const groupId = objectId();

    beforeEach(async () => {
      await prisma.externalusergroups.create({
        data: {
          id: groupId,
          name: 'test group',
          externalId: 'testExternalId',
          provider,
        },
      });
    });

    it('finds and updates existing group', async () => {
      const group = await prisma.externalusergroups.findAndUpdateOrCreateGroup(
        'edited test group',
        'testExternalId',
        provider,
      );
      expect(group.id).toBe(groupId);
      expect(group.name).toBe('edited test group');
      expect(await prisma.externalusergroups.count()).toBe(1);
    });

    it('creates new group with parent', async () => {
      const newGroup =
        await prisma.externalusergroups.findAndUpdateOrCreateGroup(
          'new group',
          'nonExistentExternalId',
          provider,
          undefined,
          groupId,
        );
      expect(await prisma.externalusergroups.count()).toBe(2);
      expect(newGroup.parentId).toBe(groupId);
      expect(newGroup.description).toBe('');
    });

    it('detaches the group from its parent when no parent is given', async () => {
      const child = await prisma.externalusergroups.create({
        data: {
          name: 'child',
          externalId: 'childExternalId',
          provider,
          parentId: groupId,
        },
      });

      const updated =
        await prisma.externalusergroups.findAndUpdateOrCreateGroup(
          'child',
          'childExternalId',
          provider,
        );

      expect(updated.id).toBe(child.id);
      expect(updated.parentId).toBeNull();
    });

    it('keeps the existing description when none is given', async () => {
      await prisma.externalusergroups.update({
        where: { id: groupId },
        data: { description: 'a description' },
      });

      const group = await prisma.externalusergroups.findAndUpdateOrCreateGroup(
        'test group',
        'testExternalId',
        provider,
      );

      expect(group.description).toBe('a description');
    });

    it('throws error when parent does not exist', async () => {
      await expect(
        prisma.externalusergroups.findAndUpdateOrCreateGroup(
          'new group',
          'nonExistentExternalId',
          provider,
          undefined,
          objectId(),
        ),
      ).rejects.toThrow('Parent does not exist.');
    });
  });

  describe('group tree queries', () => {
    const grandParentId = objectId();
    const parentId = objectId();
    const childId = objectId();
    const siblingId = objectId();
    const otherRootId = objectId();

    beforeEach(async () => {
      await prisma.externalusergroups.createMany({
        data: [
          {
            id: grandParentId,
            name: 'grand parent group',
            externalId: 'grandParentExternalId',
            provider,
            parentId: null,
          },
          {
            id: otherRootId,
            name: 'other root group',
            externalId: 'otherRootExternalId',
            provider,
          },
        ],
      });
      await prisma.externalusergroups.createMany({
        data: [
          {
            id: parentId,
            name: 'parent group',
            externalId: 'parentExternalId',
            provider,
            parentId: grandParentId,
          },
          {
            id: siblingId,
            name: 'sibling group',
            externalId: 'siblingExternalId',
            provider,
            parentId: grandParentId,
          },
        ],
      });
      await prisma.externalusergroups.create({
        data: {
          id: childId,
          name: 'child group',
          externalId: 'childExternalId',
          provider,
          parentId,
        },
      });
    });

    describe('findGroupsWithAncestorsRecursively', () => {
      it('finds ancestors for child', async () => {
        const groups =
          await prisma.externalusergroups.findGroupsWithAncestorsRecursively(
            await prisma.externalusergroups.findUniqueOrThrow({
              where: { id: childId },
            }),
          );

        expect(groups.map((group) => group.id)).toStrictEqual([
          grandParentId,
          parentId,
          childId,
        ]);
      });

      it('finds ancestors for child, excluding child', async () => {
        const groups =
          await prisma.externalusergroups.findGroupsWithAncestorsRecursively(
            await prisma.externalusergroups.findUniqueOrThrow({
              where: { id: childId },
            }),
            [],
          );

        expect(groups.map((group) => group.id)).toStrictEqual([
          grandParentId,
          parentId,
        ]);
      });

      it('returns only the group itself for a root group', async () => {
        const groups =
          await prisma.externalusergroups.findGroupsWithAncestorsRecursively(
            await prisma.externalusergroups.findUniqueOrThrow({
              where: { id: otherRootId },
            }),
          );

        expect(groups.map((group) => group.id)).toStrictEqual([otherRootId]);
      });
    });

    describe('findGroupsWithDescendantsRecursively', () => {
      it('finds the groups and all of their descendants', async () => {
        const groups =
          await prisma.externalusergroups.findGroupsWithDescendantsRecursively([
            await prisma.externalusergroups.findUniqueOrThrow({
              where: { id: grandParentId },
            }),
          ]);

        expect(groups.map((group) => group.id).sort()).toStrictEqual(
          [grandParentId, parentId, siblingId, childId].sort(),
        );
      });

      it('excludes the starting groups when an empty initial list is given', async () => {
        const groups =
          await prisma.externalusergroups.findGroupsWithDescendantsRecursively(
            [
              await prisma.externalusergroups.findUniqueOrThrow({
                where: { id: grandParentId },
              }),
            ],
            [],
          );

        expect(groups.map((group) => group.id).sort()).toStrictEqual(
          [parentId, siblingId, childId].sort(),
        );
      });
    });

    describe('findGroupsWithDescendantsById', () => {
      it('finds the group and all of its descendants', async () => {
        const groups =
          await prisma.externalusergroups.findGroupsWithDescendantsById(
            parentId,
          );

        expect(groups.map((group) => group.id).sort()).toStrictEqual(
          [parentId, childId].sort(),
        );
      });

      it('throws when the group does not exist', async () => {
        await expect(
          prisma.externalusergroups.findGroupsWithDescendantsById(objectId()),
        ).rejects.toThrow('The root user group does not exist');
      });
    });

    describe('findChildrenByParentIds', () => {
      it('finds the children only by default', async () => {
        const result = await prisma.externalusergroups.findChildrenByParentIds([
          grandParentId,
        ]);

        expect(
          result.childUserGroups.map((group) => group.id).sort(),
        ).toStrictEqual([parentId, siblingId].sort());
        expect(result.grandChildUserGroups).toBeNull();
      });

      it('also finds the grandchildren when requested', async () => {
        const result = await prisma.externalusergroups.findChildrenByParentIds(
          [grandParentId],
          true,
        );

        expect(
          result.grandChildUserGroups?.map((group) => group.id),
        ).toStrictEqual([childId]);
      });
    });

    describe('findWithPagination', () => {
      it('lists the root groups only', async () => {
        const { docs, totalDocs, limit } =
          await prisma.externalusergroups.findWithPagination({});

        expect(docs.map((group) => group.id).sort()).toStrictEqual(
          [grandParentId, otherRootId].sort(),
        );
        expect(totalDocs).toBe(2);
        expect(limit).toBe(10);
      });

      it('pages through the root groups with page and limit', async () => {
        const first = await prisma.externalusergroups.findWithPagination({
          page: 1,
          limit: 1,
        });
        const second = await prisma.externalusergroups.findWithPagination({
          page: 2,
          limit: 1,
        });

        expect(first.docs).toHaveLength(1);
        expect(second.docs).toHaveLength(1);
        expect(first.docs[0].id).not.toBe(second.docs[0].id);
        expect(first.totalDocs).toBe(2);
      });

      it('pages through the root groups with offset', async () => {
        const { docs } = await prisma.externalusergroups.findWithPagination({
          offset: 1,
          limit: 10,
        });

        expect(docs).toHaveLength(1);
      });

      it('returns every root group without a limit when pagination is disabled', async () => {
        const { docs, totalDocs, limit } =
          await prisma.externalusergroups.findWithPagination({
            pagination: false,
            limit: 1,
          });

        expect(docs).toHaveLength(2);
        expect(totalDocs).toBe(2);
        expect(limit).toBeUndefined();
      });
    });
  });
});
