export const PUBLIC_NAMESPACE = 'public';
export const RESTRICTED_LINK_NAMESPACE = 'restricted-link';
export const groupNamespace = (groupId: string): string => `group-${groupId}`;
export const onlyMeNamespace = (userId: string): string =>
  `user-${userId}-only-me`;
