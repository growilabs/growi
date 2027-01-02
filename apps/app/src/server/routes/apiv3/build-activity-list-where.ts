/**
 * Pure function that converts parsed audit-log search filter fields into a
 * Prisma `activitiesWhereInput` object.
 *
 * Extracted from the route handler for unit-testability (coding-style: pure
 * function extraction).  Has no side effects and does not access the database.
 *
 * Requirements: 2.2 — filter conversion same as Mongoose
 * Design: "apiv3/activity.ts" node in File Structure Plan
 */

import type { Prisma } from '~/generated/prisma/client';

export type ActivityListWhereInput = Prisma.activitiesWhereInput;

export type ActivityListFilterInput = {
  /** Pre-validated username array (undefined or empty → clause omitted) */
  usernames: string[] | undefined;
  /**
   * Pre-filtered action array. `undefined` = filter absent (clause omitted →
   * all results). `[]` = filter present but all actions invalid (clause emitted
   * as `action: { in: [] }` → zero results, matching the original Mongoose
   * `{ action: [] }` $in:[] behaviour, req 2.2).
   */
  actions: string[] | undefined;
  /** Period to match (undefined → clause omitted) */
  createdAt: Prisma.DateTimeFilter<'activities'> | undefined;
};

/**
 * Build a Prisma `where` object for the activities list query.
 *
 * Each clause is only included when the corresponding filter has a meaningful
 * value, mirroring the existing Mongoose conditional `Object.assign` logic.
 *
 * Username filter uses Prisma composite-type filter syntax (design R1 option a):
 *   snapshot: { is: { username: { in: [...] } } }
 */
export function buildActivityListWhere(
  input: ActivityListFilterInput,
): ActivityListWhereInput {
  const { usernames, actions, createdAt } = input;
  const where: ActivityListWhereInput = {};

  // username → snapshot composite type filter
  const canContainUsernameFilter =
    usernames != null &&
    usernames.length > 0 &&
    usernames.every((u) => typeof u === 'string');
  if (canContainUsernameFilter) {
    where.snapshot = {
      is: { username: { in: usernames } },
    };
  }

  // action filter
  //
  // Mirror the original Mongoose handler: the clause is added whenever the
  // actions input is non-null, EVEN when it is empty (all submitted actions
  // were filtered out by getAvailableActions). Mongoose treated `{ action: [] }`
  // as `{ action: { $in: [] } }` → zero results; Prisma `{ action: { in: [] } }`
  // does the same. Omitting the clause on empty would instead return ALL rows,
  // which is an observable divergence (req 2.2). The caller conveys the
  // null-vs-empty distinction: `undefined` = filter absent (omit → all results),
  // `[]` = present-but-all-invalid (emit in:[] → zero results).
  if (actions != null) {
    where.action = { in: actions };
  }

  if (createdAt != null) {
    where.createdAt = createdAt;
  }

  return where;
}
