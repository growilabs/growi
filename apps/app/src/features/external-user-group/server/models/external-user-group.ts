import { Schema } from 'mongoose';

import type { ExternalGroupProviderType } from '~/features/external-user-group/interfaces/external-user-group';
import type { externalusergroups } from '~/generated/prisma/client';
import { Prisma } from '~/generated/prisma/client';
import { getOrCreateModel } from '~/server/util/mongoose-utils';
import type { prisma } from '~/utils/prisma';

// TODO: remove mongoose model and use `prisma db push` after all models are migrated to prisma.
// Until then, use mongoose to automatically create collections and indexes when connected.
const schema = new Schema(
  {
    name: { type: String, required: true },
    parent: {
      type: Schema.Types.ObjectId,
      ref: 'ExternalUserGroup',
      index: true,
    },
    description: { type: String, default: '' },
    externalId: { type: String, required: true, unique: true },
    provider: { type: String, required: true },
  },
  {
    timestamps: true,
  },
);
// group name should be unique for each provider
schema.index({ name: 1, provider: 1 }, { unique: true });
getOrCreateModel('ExternalUserGroup', schema);

const PAGE_ITEMS = 10;

// `parentId: null` alone does not match documents that have no `parent` field at all,
// which Mongoose's `{ parent: null }` did
const ROOT_GROUP_WHERE = {
  OR: [{ parentId: null }, { parentId: { isSet: false } }],
};

// `_id` / `__v` are the backward-compat aliases declared in the extension below.
export type ExternalUserGroupRow = externalusergroups & {
  _id: string;
  __v: number;
};

export const extension = Prisma.defineExtension((client) => {
  return client.$extends({
    result: {
      externalusergroups: {
        // for backward compatibility with mongoose
        _id: {
          needs: { id: true },
          compute(model) {
            return model.id;
          },
        },
        // for backward compatibility with mongoose
        __v: {
          needs: { v: true },
          compute(model) {
            return model.v;
          },
        },
      },
    },
    model: {
      externalusergroups: {
        /**
         * Find group that has specified externalId and update, or create one if it doesn't exist.
         */
        async findAndUpdateOrCreateGroup(
          name: string,
          externalId: string,
          provider: ExternalGroupProviderType,
          description?: string,
          parentId?: string,
        ): Promise<ExternalUserGroupRow> {
          const context =
            Prisma.getExtensionContext<typeof prisma.externalusergroups>(this);

          if (parentId != null) {
            const parent = await context.findUnique({
              where: { id: parentId },
            });
            if (parent == null) {
              throw Error('Parent does not exist.');
            }
          }

          const data = {
            name,
            description,
            provider,
            parentId: parentId ?? null,
          };
          return context.upsert({
            where: { externalId },
            create: { ...data, externalId },
            update: data,
          });
        },

        /**
         * List root groups. `pagination: false` returns all of them.
         */
        async findWithPagination(opts: {
          page?: number;
          limit?: number;
          offset?: number;
          pagination?: boolean;
        }): Promise<{
          docs: ExternalUserGroupRow[];
          totalDocs: number;
          limit: number;
        }> {
          const context =
            Prisma.getExtensionContext<typeof prisma.externalusergroups>(this);
          const where = ROOT_GROUP_WHERE;

          if (opts.pagination === false) {
            const docs = await context.findMany({ where });
            return { docs, totalDocs: docs.length, limit: docs.length };
          }

          const limit = opts.limit ?? PAGE_ITEMS;
          const offset = opts.offset ?? ((opts.page ?? 1) - 1) * limit;
          const { docs, totalDocs } = await context.paginate({
            where,
            offset,
            limit,
          });
          return { docs, totalDocs, limit };
        },

        /**
         * Without `parentIds` the root groups are returned, as `{ parent: { $in: undefined } }` did.
         */
        async findChildrenByParentIds(
          parentIds: string[] | undefined,
          includeGrandChildren = false,
        ): Promise<{
          childUserGroups: ExternalUserGroupRow[];
          grandChildUserGroups: ExternalUserGroupRow[] | null;
        }> {
          const context =
            Prisma.getExtensionContext<typeof prisma.externalusergroups>(this);

          const childUserGroups = await context.findMany({
            where:
              parentIds == null
                ? ROOT_GROUP_WHERE
                : { parentId: { in: parentIds } },
          });
          const grandChildUserGroups = includeGrandChildren
            ? await context.findMany({
                where: { parentId: { in: childUserGroups.map((g) => g.id) } },
              })
            : null;

          return { childUserGroups, grandChildUserGroups };
        },

        /**
         * Prepend the ancestors of `group` to `ancestors` (root first).
         * Pass `[]` as `ancestors` to exclude `group` itself from the result.
         */
        async findGroupsWithAncestorsRecursively(
          group: ExternalUserGroupRow,
          ancestors: ExternalUserGroupRow[] = [group],
        ): Promise<ExternalUserGroupRow[]> {
          const context =
            Prisma.getExtensionContext<typeof prisma.externalusergroups>(this);

          let result = ancestors;
          let current = group;
          while (current.parentId != null) {
            const parent = await context.findUnique({
              where: { id: current.parentId },
            });
            if (parent == null) {
              break;
            }
            result = [parent, ...result];
            current = parent;
          }
          return result;
        },

        /**
         * Append all descendants of `groups` to `descendants`.
         * Pass `[]` as `descendants` to exclude `groups` themselves from the result.
         * TODO: use $graphLookup
         */
        async findGroupsWithDescendantsRecursively(
          groups: ExternalUserGroupRow[],
          descendants: ExternalUserGroupRow[] = groups,
        ): Promise<ExternalUserGroupRow[]> {
          const context =
            Prisma.getExtensionContext<typeof prisma.externalusergroups>(this);

          let result = descendants;
          let current = groups;
          while (current.length > 0) {
            current = await context.findMany({
              where: { parentId: { in: current.map((g) => g.id) } },
            });
            result = result.concat(current);
          }
          return result;
        },

        async findGroupsWithDescendantsById(
          groupId: string,
        ): Promise<ExternalUserGroupRow[]> {
          const context =
            Prisma.getExtensionContext<typeof prisma.externalusergroups>(this);

          const root = await context.findUnique({ where: { id: groupId } });
          if (root == null) {
            throw Error('The root user group does not exist');
          }
          return context.findGroupsWithDescendantsRecursively([root]);
        },
      },
    },
  });
});
