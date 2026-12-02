import type { PagelinkbackfilljobsRequestedScope } from '~/generated/prisma/client';

import type { BackfillScope } from '../../interfaces/backfill-start-request';
import { BackfillScopeKind } from '../../interfaces/page-link-backfill';

// `requestedScope` is stored flat, with the fields other kinds use set to null. These two
// functions are the only places that know that shape.

/** The stored form of `scope`, for a raw command; a date travels as Extended JSON. */
export const toStoredScope = (scope: BackfillScope) => ({
  kind: scope.kind,
  maxPages: scope.kind === BackfillScopeKind.MAX_PAGES ? scope.maxPages : null,
  since:
    scope.kind === BackfillScopeKind.SINCE
      ? { $date: scope.since.toISOString() }
      : null,
});

/**
 * The start scope a stored `requestedScope` holds.
 *
 * @throws when there is no scope, its kind is unknown, or it lacks the field its kind needs
 */
export const parseStoredScope = (
  stored: PagelinkbackfilljobsRequestedScope | null,
): BackfillScope => {
  switch (stored?.kind) {
    case BackfillScopeKind.ALL:
      return { kind: BackfillScopeKind.ALL };
    case BackfillScopeKind.SINCE:
      if (stored.since == null) throw new Error('since scope has no date');
      return { kind: BackfillScopeKind.SINCE, since: stored.since };
    case BackfillScopeKind.MAX_PAGES: {
      const { maxPages } = stored;
      if (maxPages == null || !Number.isInteger(maxPages) || maxPages <= 0) {
        throw new Error(`maxPages scope is invalid: ${String(maxPages)}`);
      }
      return { kind: BackfillScopeKind.MAX_PAGES, maxPages };
    }
    default:
      throw new Error(`unknown backfill scope: ${String(stored?.kind)}`);
  }
};
