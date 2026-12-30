import type { ExternalUserGroupRow } from '~/features/external-user-group/server/models/external-user-group';
import type { GroupStore } from '~/server/service/user-group/group-store';
import { prisma } from '~/utils/prisma';

import ExternalUserGroupRelation from '../models/external-user-group-relation';

export const externalUserGroupStore: GroupStore<ExternalUserGroupRow> = {
  findById: (id) => prisma.externalusergroups.findUnique({ where: { id } }),
  findWithDescendants: (roots) =>
    prisma.externalusergroups.findGroupsWithDescendantsRecursively(roots),
  deleteGroups: async (groups) => {
    const { count } = await prisma.externalusergroups.deleteMany({
      where: { id: { in: groups.map((g) => g.id) } },
    });
    return { deletedCount: count };
  },
  removeRelations: (groups) =>
    ExternalUserGroupRelation.removeAllByUserGroups(groups),
};
