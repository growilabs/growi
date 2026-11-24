import type { ExternalUserGroupRow } from '~/features/external-user-group/server/models/external-user-group';
import { deleteGroupsLeafFirst } from '~/server/service/user-group/delete-groups-leaf-first';
import type { GroupStore } from '~/server/service/user-group/group-store';
import { prisma } from '~/utils/prisma';

import ExternalUserGroupRelation from '../models/external-user-group-relation';

export const externalUserGroupStore: GroupStore<ExternalUserGroupRow> = {
  findById: (id) => prisma.externalusergroups.findUnique({ where: { id } }),
  findWithDescendants: (roots) =>
    prisma.externalusergroups.findGroupsWithDescendantsRecursively(roots),
  deleteLeafFirst: (groups) =>
    deleteGroupsLeafFirst(prisma.externalusergroups, groups),
  removeRelations: (groups) =>
    ExternalUserGroupRelation.removeAllByUserGroups(groups),
};
