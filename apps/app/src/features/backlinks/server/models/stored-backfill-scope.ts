import type { PagelinkbackfilljobsRequestedScope } from '~/generated/prisma/client';

import type { BackfillScope } from '../../interfaces/backfill-start-request';
import { BackfillScopeKind } from '../../interfaces/page-link-backfill';

// `requestedScope` is stored flat, with the fields other kinds use set to null. These two
// functions are the only places that know that shape. Both switch over every kind with no
// default, so a kind added to `BackfillScope` fails to compile here until it is handled.

/** `requestedScope` as a raw command writes it; a date travels as Extended JSON. */
export type StoredScopeInput = {
  readonly kind: BackfillScopeKind;
  readonly maxPages: number | null;
  readonly since: { readonly $date: string } | null;
  readonly ignoreSizeCap: boolean | null;
};

export const toStoredScope = (scope: BackfillScope): StoredScopeInput => {
  switch (scope.kind) {
    case BackfillScopeKind.ALL:
      return {
        kind: scope.kind,
        maxPages: null,
        since: null,
        ignoreSizeCap: null,
      };
    case BackfillScopeKind.MAX_PAGES:
      return {
        kind: scope.kind,
        maxPages: scope.maxPages,
        since: null,
        ignoreSizeCap: null,
      };
    case BackfillScopeKind.SINCE:
      return {
        kind: scope.kind,
        maxPages: null,
        since: { $date: scope.since.toISOString() },
        ignoreSizeCap: null,
      };
    case BackfillScopeKind.SKIPPED:
      return {
        kind: scope.kind,
        maxPages: null,
        since: null,
        ignoreSizeCap: scope.ignoreSizeCap,
      };
  }
};

const SCOPE_KINDS: ReadonlySet<string> = new Set(
  Object.values(BackfillScopeKind),
);

const isScopeKind = (kind: string): kind is BackfillScopeKind =>
  SCOPE_KINDS.has(kind);

/**
 * The start scope a stored `requestedScope` holds.
 *
 * @throws when there is no scope, its kind is unknown, or it lacks the field its kind needs
 */
export const parseStoredScope = (
  stored: PagelinkbackfilljobsRequestedScope | null,
): BackfillScope => {
  if (stored == null || !isScopeKind(stored.kind)) {
    throw new Error(`unknown backfill scope: ${String(stored?.kind)}`);
  }
  const kind = stored.kind;
  switch (kind) {
    case BackfillScopeKind.ALL:
      return { kind };
    case BackfillScopeKind.SINCE:
      if (stored.since == null) throw new Error('since scope has no date');
      return { kind, since: stored.since };
    case BackfillScopeKind.MAX_PAGES: {
      const { maxPages } = stored;
      if (maxPages == null || !Number.isInteger(maxPages) || maxPages <= 0) {
        throw new Error(`maxPages scope is invalid: ${String(maxPages)}`);
      }
      return { kind, maxPages };
    }
    case BackfillScopeKind.SKIPPED: {
      // Nullable in the schema, since the other kinds leave it unset.
      const { ignoreSizeCap } = stored;
      if (ignoreSizeCap == null) {
        throw new Error('skipped scope has no ignoreSizeCap');
      }
      return { kind, ignoreSizeCap };
    }
  }
};
