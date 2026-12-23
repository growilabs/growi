import { PageGrant } from '@growi/core';

import { isExcludedFromVault, map } from '../vault-path-mapper.js';
import {
  groupNamespace,
  onlyMeNamespace,
  PUBLIC_NAMESPACE,
  RESTRICTED_LINK_NAMESPACE,
} from './namespace-names.js';
import {
  NONE,
  type PageRecord,
  type PlacementTarget,
  type ResolvedPlacement,
} from './types.js';

/**
 * Derive the namespace list for a page from its grant.
 * Trash, emptiness and revision checks are the caller's job (see resolvePlacement).
 */
const derivePageNamespaces = (page: PageRecord): readonly string[] => {
  switch (page.grant) {
    case PageGrant.GRANT_PUBLIC:
      return [PUBLIC_NAMESPACE];

    case PageGrant.GRANT_RESTRICTED:
      return [RESTRICTED_LINK_NAMESPACE];

    case PageGrant.GRANT_USER_GROUP:
      // Each granted group maps to a distinct namespace
      return page.grantedGroupIds.map(groupNamespace);

    case PageGrant.GRANT_OWNER:
      // Read access to an only-me page is decided by grantedUsers, not by the
      // creator. No granted user means no namespace.
      return page.grantedUserIds.map(onlyMeNamespace);

    default:
      return [];
  }
};

/**
 * Decide where a page's file is placed. Pure: the same record always yields the same result.
 * A page with no placement is one that is absent, in the trash, empty, has no revision,
 * or has a grant this rule does not know (including a missing grant).
 */
export const resolvePlacement = (
  page: PageRecord | null,
): ResolvedPlacement => {
  if (page == null) {
    return NONE;
  }
  if (isExcludedFromVault(page.path) || page.isEmpty) {
    return NONE;
  }
  if (page.revisionId == null) {
    return NONE;
  }

  const namespaces = [...new Set(derivePageNamespaces(page))];
  if (namespaces.length === 0) {
    return NONE;
  }

  const filePath = map(page.path);
  const targets: PlacementTarget[] = namespaces.map((namespace) => ({
    namespace,
    filePath,
  }));

  return { kind: 'placed', revisionId: page.revisionId, targets };
};
