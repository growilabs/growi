import { z } from 'zod';

import { BackfillScopeKind } from './page-link-backfill';

// Kept out of `page-link-backfill.ts`: the client imports values from there, and this module's
// top-level schema would pull zod into its bundle. The client only needs the types below.

// `requestedScope.maxPages` is a Prisma `Int`, so a larger N could not be read back.
const MAX_PAGES_LIMIT = 2_147_483_647;

/** A start request's body. Types are checked, never coerced, so "5" is not a page count. */
export const backfillStartRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal(BackfillScopeKind.ALL) }),
  z.strictObject({
    kind: z.literal(BackfillScopeKind.MAX_PAGES),
    maxPages: z.number().int().min(1).max(MAX_PAGES_LIMIT),
  }),
  z.strictObject({
    kind: z.literal(BackfillScopeKind.SINCE),
    since: z.iso.datetime({ offset: true }).transform((iso) => new Date(iso)),
  }),
  // Only this kind carries `ignoreSizeCap`, so no date scope can ask to ignore the cap.
  z.strictObject({
    kind: z.literal(BackfillScopeKind.SKIPPED),
    ignoreSizeCap: z.boolean(),
  }),
]);

/**
 * Body of `POST /_api/v3/backlinks-backfill/start`: the scope of the run to request; `since` is
 * an ISO 8601 date-time and not in the future.
 */
export type BacklinksBackfillStartRequest = z.input<
  typeof backfillStartRequestSchema
>;

/** A validated start scope, as stored in `requestedScope`. */
export type BackfillScope = z.output<typeof backfillStartRequestSchema>;
