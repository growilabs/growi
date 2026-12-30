import type { Document, Model } from 'mongoose';
import { Schema } from 'mongoose';

import type { ObjectIdLike } from '~/server/interfaces/mongoose-utils';
import UserGroupRelation from '~/server/models/user-group-relation';
import { prisma } from '~/utils/prisma';

import { getOrCreateModel } from '../../../../server/util/mongoose-utils';
import type { IExternalUserGroupRelation } from '../../interfaces/external-user-group';
import type { ExternalUserGroupRow } from './external-user-group';

export interface ExternalUserGroupRelationDocument
  extends IExternalUserGroupRelation,
    Document {}

export interface ExternalUserGroupRelationModel
  extends Model<ExternalUserGroupRelationDocument> {
  // biome-ignore lint/suspicious/noExplicitAny: ignore
  [x: string]: any; // for old methods

  PAGE_ITEMS: 50;

  removeAllByUserGroups: (
    groupsToDelete: ExternalUserGroupRow[],
  ) => Promise<any>;

  findAllUserIdsForUserGroups: (
    userGroupIds: ObjectIdLike[],
  ) => Promise<string[]>;

  findGroupsWithDescendantsByGroupAndUser: (
    group: ExternalUserGroupRow,
    user,
  ) => Promise<ExternalUserGroupRow[]>;

  countByGroupIdsAndUser: (
    userGroupIds: ObjectIdLike[],
    userData,
  ) => Promise<number>;

  findAllGroupsForUser: (user) => Promise<ExternalUserGroupRow[]>;

  findAllUserGroupIdsRelatedToUser: (user) => Promise<ObjectIdLike[]>;
}

const schema = new Schema<
  ExternalUserGroupRelationDocument,
  ExternalUserGroupRelationModel
>(
  {
    relatedGroup: {
      type: Schema.Types.ObjectId,
      ref: 'ExternalUserGroup',
      required: true,
    },
    relatedUser: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  },
);

schema.statics.createRelations = UserGroupRelation.createRelations;

schema.statics.removeAllByUserGroups = UserGroupRelation.removeAllByUserGroups;

schema.statics.findAllRelation = UserGroupRelation.findAllRelation;

schema.statics.removeAllInvalidRelations =
  UserGroupRelation.removeAllInvalidRelations;

// Not shared with UserGroupRelation: external groups are Prisma rows (string ids, `parentId`)
schema.statics.findGroupsWithDescendantsByGroupAndUser = async function (
  group: ExternalUserGroupRow,
  user,
): Promise<ExternalUserGroupRow[]> {
  const relatedGroupIds = await this.findAllUserGroupIdsRelatedToUser(user);
  const memberGroups = await prisma.externalusergroups.findMany({
    where: { id: { in: relatedGroupIds.map(String) } },
  });

  // Each group is taken out once, which also stops on cyclic parents
  const remaining = new Map(memberGroups.map((g) => [g.id, g]));
  remaining.delete(group.id);

  const result = [group];
  let parentIds = new Set([group.id]);
  while (parentIds.size > 0) {
    const children = [...remaining.values()].filter(
      (g) => g.parentId != null && parentIds.has(g.parentId),
    );
    for (const child of children) {
      remaining.delete(child.id);
    }
    result.push(...children);
    parentIds = new Set(children.map((g) => g.id));
  }
  return result;
};

schema.statics.countByGroupIdsAndUser =
  UserGroupRelation.countByGroupIdsAndUser;

schema.statics.findAllUserIdsForUserGroups =
  UserGroupRelation.findAllUserIdsForUserGroups;

schema.statics.findAllUserGroupIdsRelatedToUser =
  UserGroupRelation.findAllUserGroupIdsRelatedToUser;

// Not shared with UserGroupRelation: returns Prisma rows, not populated Mongoose documents
schema.statics.findAllGroupsForUser = async function (
  user,
): Promise<ExternalUserGroupRow[]> {
  const relations = await this.find({ relatedUser: user._id }).select(
    'relatedGroup',
  );
  const groupIds = relations.map((relation) => String(relation.relatedGroup));
  const groups = await prisma.externalusergroups.findMany({
    where: { id: { in: groupIds } },
  });

  // Keep the relation order and skip relations whose group no longer exists.
  // `parent` is the Mongoose-era name of `parentId`.
  const groupById = new Map(groups.map((group) => [group.id, group]));
  return groupIds.flatMap((id) => {
    const group = groupById.get(id);
    return group != null ? [{ ...group, parent: group.parentId }] : [];
  });
};

export default getOrCreateModel<
  ExternalUserGroupRelationDocument,
  ExternalUserGroupRelationModel
>('ExternalUserGroupRelation', schema);
