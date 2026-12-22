import type { IGrantedGroup, Ref } from '@growi/core';
import { GroupType, getIdStringForRef, PageGrant } from '@growi/core';
import mongoose from 'mongoose';

import type { ResolvedOperationInput } from '~/features/change-proposal/interfaces';
import ExternalUserGroup from '~/features/external-user-group/server/models/external-user-group';
import type { PageDocument, PageModel } from '~/server/models/page';
import UserGroup from '~/server/models/user-group';

import { type AudienceFacts, isReadPageNarrower } from '../domain';
import type { ReadEntry } from './read-ledger';

type GrantFields = {
  readonly _id: unknown;
  readonly grant?: number | null;
  readonly grantedUsers?: readonly Ref<unknown>[] | null;
  readonly grantedGroups?: readonly IGrantedGroup[] | null;
};

const pageModel = (): PageModel =>
  mongoose.model<PageDocument, PageModel>('Page');

// Group id -> the group itself plus its descendants; null when the group is gone.
type DescendantCache = Map<string, Promise<readonly string[] | null>>;

const loadGroupWithDescendants = (
  group: IGrantedGroup,
  cache: DescendantCache,
): Promise<readonly string[] | null> => {
  const id = getIdStringForRef(group.item);
  const cacheKey = `${group.type}:${id}`;
  const cached = cache.get(cacheKey);
  if (cached != null) {
    return cached;
  }
  const model =
    group.type === GroupType.userGroup ? UserGroup : ExternalUserGroup;
  const loaded = model
    .findGroupsWithDescendantsById(id)
    .then((groups: readonly { _id: unknown }[]) =>
      groups.map((g) => String(g._id)),
    )
    // Throws when the group no longer exists; the page's audience is then unknown
    .catch(() => null);
  cache.set(cacheKey, loaded);
  return loaded;
};

const toGroupsAudience = async (
  pageId: string | null,
  grantedGroups: readonly IGrantedGroup[],
  cache: DescendantCache,
): Promise<AudienceFacts> => {
  if (grantedGroups.length === 0) {
    return { kind: 'unknown', pageId };
  }
  const expanded = await Promise.all(
    grantedGroups.map((group) => loadGroupWithDescendants(group, cache)),
  );
  if (expanded.some((ids) => ids == null)) {
    return { kind: 'unknown', pageId };
  }
  return {
    kind: 'groups',
    pageId,
    groupIds: grantedGroups.map((g) => getIdStringForRef(g.item)),
    applicableGroupIds: [...new Set(expanded.flatMap((ids) => ids ?? []))],
  };
};

// `pageId` is null for the audience a page to be created inherits, so it never
// counts as the same page as a read ancestor.
const toAudience = (
  page: GrantFields,
  pageId: string | null,
  cache: DescendantCache,
): AudienceFacts | Promise<AudienceFacts> => {
  switch (page.grant) {
    case PageGrant.GRANT_PUBLIC:
      return { kind: 'public', pageId };
    case PageGrant.GRANT_RESTRICTED:
      return pageId == null
        ? { kind: 'unknown', pageId }
        : { kind: 'link-only', pageId };
    case PageGrant.GRANT_SPECIFIED:
    case PageGrant.GRANT_OWNER: {
      const userIds = (page.grantedUsers ?? []).map((u) =>
        getIdStringForRef(u),
      );
      return userIds.length === 0
        ? { kind: 'unknown', pageId }
        : { kind: 'users', pageId, userIds };
    }
    case PageGrant.GRANT_USER_GROUP:
      return toGroupsAudience(pageId, page.grantedGroups ?? [], cache);
    default:
      return { kind: 'unknown', pageId };
  }
};

const loadAudiences = async (
  pageIds: readonly string[],
  cache: DescendantCache,
): Promise<ReadonlyMap<string, AudienceFacts>> => {
  const unique = [...new Set(pageIds)];
  const queryable = unique.filter((id) => mongoose.isValidObjectId(id));
  const pages: readonly GrantFields[] =
    queryable.length === 0
      ? []
      : await pageModel()
          .find(
            { _id: { $in: queryable } },
            { grant: 1, grantedUsers: 1, grantedGroups: 1 },
          )
          .lean<GrantFields[]>();
  const found = new Map(pages.map((page) => [String(page._id), page]));
  const entries = await Promise.all(
    unique.map(async (id): Promise<[string, AudienceFacts]> => {
      const page = found.get(id);
      return [
        id,
        page == null
          ? { kind: 'unknown', pageId: id }
          : await toAudience(page, id, cache),
      ];
    }),
  );
  return new Map(entries);
};

const loadInherited = async (
  path: string,
  cache: DescendantCache,
): Promise<AudienceFacts> => {
  const ancestor = await pageModel().findNonEmptyClosestAncestor(path);
  // pageService.create makes a page public when it has no ancestor to inherit from
  if (ancestor == null) {
    return { kind: 'public', pageId: null };
  }
  return toAudience(ancestor, null, cache);
};

// A page that does not exist (or an id that cannot name one) is 'unknown'.
export const loadPageAudiences = (
  pageIds: readonly string[],
): Promise<ReadonlyMap<string, AudienceFacts>> =>
  loadAudiences(pageIds, new Map());

// The audience a page created at `path` inherits from its nearest non-empty ancestor.
export const loadInheritedAudience = (path: string): Promise<AudienceFacts> =>
  loadInherited(path, new Map());

const unknownAudience: AudienceFacts = { kind: 'unknown', pageId: null };

export const findNarrowerReadsPerTarget = async (args: {
  readonly targets: readonly ResolvedOperationInput[];
  readonly reads: readonly ReadEntry[];
  readonly requesterId: string;
}): Promise<readonly (readonly string[])[]> => {
  const { targets, reads, requesterId } = args;
  const readPageIds = [...new Set(reads.map((read) => read.pageId))];
  if (readPageIds.length === 0) {
    return targets.map(() => []);
  }

  const cache: DescendantCache = new Map();
  const existingTargetIds = targets.flatMap((op) =>
    op.type === 'create' ? [] : [op.page.id],
  );
  const audiences = await loadAudiences(
    [...readPageIds, ...existingTargetIds],
    cache,
  );
  const targetAudiences = await Promise.all(
    targets.map((op) =>
      op.type === 'create'
        ? loadInherited(op.path, cache)
        : Promise.resolve(audiences.get(op.page.id) ?? unknownAudience),
    ),
  );

  return targetAudiences.map((target) =>
    readPageIds.filter((id) =>
      isReadPageNarrower(
        audiences.get(id) ?? { kind: 'unknown', pageId: id },
        target,
        requesterId,
      ),
    ),
  );
};
