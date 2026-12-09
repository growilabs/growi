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

export const isReadPageNarrower = (
  read: AudienceFacts,
  target: AudienceFacts,
  requesterId: string,
): boolean => {
  throw new Error('not implemented: isReadPageNarrower');
};
