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
import { addMinutes } from 'date-fns/addMinutes';
import { isValid } from 'date-fns/isValid';
import { parseISO } from 'date-fns/parseISO';
import { z } from 'zod';

import type { ISearchFilter } from '~/interfaces/activity';
import { prisma } from '~/utils/prisma';

import {
  type ActivityListFilterInput,
  buildActivityListWhere,
} from './build-activity-list-where';

/**
 * A date-time without a time zone is rejected, because it would be read in the
 * time zone of the server.
 */
function parseInstant(
  name: 'dateFrom' | 'dateTo',
  value: unknown,
): Date | undefined {
  if (value == null) {
    return undefined;
  }
  const result = z.iso.datetime({ offset: true }).safeParse(value);
  if (result.success) {
    const date = new Date(result.data);
    // The offset can move the year out of the four digits Prisma can convert.
    const utcYear = date.getUTCFullYear();
    if (utcYear >= 0 && utcYear <= 9999) {
      return date;
    }
  }
  throw new ErrorV3(
    `searchFilter.${name} must be an ISO 8601 date-time with a time zone`,
    'invalid_date_filter',
  );
}

/**
 * Resolve the two ways to give a period into one `createdAt` condition.
 *
 * - `dates`: days in the time zone of the server. The last day, or the day of
 *   `startDate` when it is alone, counts as 23 hours 59 minutes. `endDate` alone
 *   and invalid values are no condition (req 2.2, same as the Mongoose route).
 * - `dateFrom` / `dateTo`: used as they are, like the audit log export.
 *
 * Throws when `dateFrom` / `dateTo` is malformed, or comes together with `dates`.
 */
function resolvePeriod(
  filter: ISearchFilter,
): ActivityListFilterInput['createdAt'] {
  const { dates } = filter;
  const startDate = parseISO(dates?.startDate || '');
  const endDate = parseISO(dates?.endDate || '');

  const dateFrom = parseInstant('dateFrom', filter.dateFrom);
  const dateTo = parseInstant('dateTo', filter.dateTo);

  if (dateFrom != null || dateTo != null) {
    if (dates?.startDate || dates?.endDate) {
      throw new ErrorV3(
        'searchFilter.dates cannot be combined with searchFilter.dateFrom or searchFilter.dateTo',
        'invalid_date_filter',
      );
    }
    return { gte: dateFrom, lte: dateTo };
  }

  if (!isValid(startDate)) {
    return undefined;
  }
  const lastDate = isValid(endDate) ? endDate : startDate;
  return { gte: startDate, lt: addMinutes(lastDate, 1439) };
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
 * Throws when the period is malformed (see resolvePeriod).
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

  return buildActivityListWhere({
    usernames: parsedSearchFilter.usernames,
    actions: searchableActions,
    createdAt: resolvePeriod(parsedSearchFilter),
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
