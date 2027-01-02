import type { VaultReconcileScope } from '@growi/core/dist/interfaces/vault';
import { escapeStringForMongoRegex } from '@growi/core/dist/utils';

/**
 * Builds the query condition selecting the documents whose `field` (a GROWI
 * page path) falls in `scope`: every path, a subtree (the root and the paths
 * under it), or one exact path.
 */
export function scopePathFilter(
  field: string,
  scope: VaultReconcileScope,
): Record<string, unknown> {
  switch (scope.kind) {
    case 'all':
      return {};
    case 'page':
      return { [field]: scope.pagePath };
    case 'subtree': {
      const root = scope.pagePath.replace(/\/+$/, '');
      // The subtree of `/` is every page; a prefix of `//` would match none.
      if (root === '') {
        return {};
      }
      return {
        $or: [
          { [field]: root },
          {
            [field]: {
              $regex: new RegExp(`^${escapeStringForMongoRegex(root)}/`),
            },
          },
        ],
      };
    }
  }
}

/** The condition reading documents after `afterId` in `_id` order. */
export function afterIdFilter(afterId: string | null): Record<string, unknown> {
  return afterId == null ? {} : { _id: { $gt: afterId } };
}
