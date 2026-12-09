export type AudienceFacts =
  | { readonly kind: 'public'; readonly pageId: string | null }
  | { readonly kind: 'link-only'; readonly pageId: string }
  // owner-only / legacy specified
  | {
      readonly kind: 'users';
      readonly pageId: string | null;
      readonly userIds: readonly string[];
    }
  | {
      readonly kind: 'groups';
      readonly pageId: string | null;
      readonly groupIds: readonly string[];
      readonly applicableGroupIds: readonly string[];
    }
  | { readonly kind: 'unknown'; readonly pageId: string | null };

// An empty list cannot be confirmed to fit, so it never counts as contained.
const isNonEmptySubset = (
  subset: readonly string[],
  superset: readonly string[],
): boolean => subset.length > 0 && subset.every((id) => superset.includes(id));

// Rules 1-7 of design.md (isReadPageNarrower), applied top to bottom; anything
// not covered is treated as narrower.
export const isReadPageNarrower = (
  read: AudienceFacts,
  target: AudienceFacts,
  requesterId: string,
): boolean => {
  if (
    target.kind === 'users' &&
    isNonEmptySubset(target.userIds, [requesterId])
  ) {
    return false;
  }
  if (read.pageId != null && read.pageId === target.pageId) {
    return false;
  }
  if (read.kind === 'unknown' || target.kind === 'unknown') {
    return true;
  }
  if (read.kind === 'public') {
    return false;
  }
  if (read.kind === 'link-only') {
    return true;
  }
  if (
    read.kind === 'users' &&
    target.kind === 'users' &&
    isNonEmptySubset(target.userIds, read.userIds)
  ) {
    return false;
  }
  if (
    read.kind === 'groups' &&
    target.kind === 'groups' &&
    isNonEmptySubset(target.groupIds, read.applicableGroupIds)
  ) {
    return false;
  }
  return true;
};
