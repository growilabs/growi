/**
 * Shared audit-log list logic used by both transports:
 *  - GET  /_api/v3/activity        (legacy, kept for API/PAT backward compat)
 *  - POST /_api/v3/activity/list   (used by the admin UI to avoid a long URL)
 *
 * Extracted from the route handler so the two routes share one implementation
 * (single source of truth — no filter/serialize drift between GET and POST).
 *
 * `resolveActivityListWhere` is pure and receives `availableActions` as input
 * (the caller owns "what actions exist"), so it is unit-testable without a
 * Crowi/DB (coding-style: executors take their work-set as input).
 */

import { ErrorV3 } from '@growi/core/dist/models';
import { serializeUserSecurely } from '@growi/core/dist/models/serializers';
import { isValid } from 'date-fns/isValid';
import { parseISO } from 'date-fns/parseISO';

import type { ISearchFilter } from '~/interfaces/activity';
import { prisma } from '~/utils/prisma';

import { buildActivityListWhere } from './build-activity-list-where';

const ENDS_WITH_TIME_ZONE = /T.+(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * A value without a time or a time zone is rejected, because it would be read in
 * the time zone of the server. `parseISO` checks the calendar, which `Date` does
 * not: it turns February 30 into March 2.
 */
function parseInstant(
  name: 'dateFrom' | 'dateTo',
  value: unknown,
): Date | undefined {
  if (value == null) {
    return undefined;
  }
  if (
    typeof value === 'string' &&
    ENDS_WITH_TIME_ZONE.test(value) &&
    isValid(parseISO(value))
  ) {
    const date = new Date(value);
    if (isValid(date)) {
      return date;
    }
  }
  throw new ErrorV3(
    `searchFilter.${name} must be an ISO 8601 date-time with a time zone`,
    'invalid_date_filter',
  );
}

/**
 * Convert a parsed search filter into a Prisma `where` object.
 *
 * The action list is intersected with `availableActions` (the actions actually
 * available under the current audit-log config). The null-vs-empty distinction
 * is preserved for buildActivityListWhere (req 2.2):
 *  - `actions` absent (undefined)        → searchableActions undefined → clause omitted → all results
 *  - `actions` present but all invalid   → searchableActions []        → in:[]          → zero results
 *
 * Throws when `dateFrom` / `dateTo` is malformed, or comes together with `dates`.
 */
export function resolveActivityListWhere(
  availableActions: readonly string[],
  parsedSearchFilter: ISearchFilter,
): ReturnType<typeof buildActivityListWhere> {
  let searchableActions: string[] | undefined;
  if (parsedSearchFilter.actions != null) {
    searchableActions = parsedSearchFilter.actions.filter((action) =>
      availableActions.includes(action),
    );
  }

  const startDate = parseISO(parsedSearchFilter?.dates?.startDate || '');
  const endDate = parseISO(parsedSearchFilter?.dates?.endDate || '');

  const dateFrom = parseInstant('dateFrom', parsedSearchFilter.dateFrom);
  const dateTo = parseInstant('dateTo', parsedSearchFilter.dateTo);

  const hasDates =
    !!parsedSearchFilter.dates?.startDate ||
    !!parsedSearchFilter.dates?.endDate;
  if (hasDates && (dateFrom != null || dateTo != null)) {
    throw new ErrorV3(
      'searchFilter.dates cannot be combined with searchFilter.dateFrom or searchFilter.dateTo',
      'invalid_date_filter',
    );
  }

  return buildActivityListWhere({
    usernames: parsedSearchFilter.usernames,
    actions: searchableActions,
    startDate: isValid(startDate) ? startDate : undefined,
    endDate: isValid(endDate) ? endDate : undefined,
    dateFrom,
    dateTo,
  });
}

/**
 * Paginate activities and remap each doc to the old Mongoose response shape
 * (req 2.3): drop `userId`, keep serialized `user`, keep _id/__v and all other
 * scalar fields.
 */
export async function paginateAndSerializeActivities(
  where: ReturnType<typeof buildActivityListWhere>,
  limit: number,
  offset: number,
): Promise<Record<string, unknown>> {
  const paginateResult = await prisma.activities.paginate({
    where,
    orderBy: { createdAt: 'desc' },
    offset,
    limit,
    include: { user: true },
  });

  const serializedDocs = paginateResult.docs.map((doc) => {
    const { user, userId, ...rest } = doc;
    return {
      // The Prisma `users` type has nullable fields (e.g. name: string|null)
      // while `IUser` requires non-nullable. At runtime they map to the same
      // MongoDB document. Cast to Ref<IUser> so serializeUserSecurely resolves.
      // biome-ignore lint/suspicious/noExplicitAny: Prisma users type diverges from Ref<IUser> only in nullability; same runtime document
      user: serializeUserSecurely(user as any),
      ...rest,
    };
  });

  return {
    ...paginateResult,
    docs: serializedDocs,
  };
}
