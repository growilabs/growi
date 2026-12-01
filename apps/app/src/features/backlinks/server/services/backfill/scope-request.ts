import { z } from 'zod';

import {
  type BackfillScope,
  backfillStartRequestSchema,
} from '../../../interfaces/backfill-start-request';
import { BackfillScopeKind } from '../../../interfaces/page-link-backfill';

export type BackfillScopeParseResult =
  | { readonly ok: true; readonly scope: BackfillScope }
  | { readonly ok: false; readonly reason: string };

/**
 * Validate a start request's body.
 *
 * @param now the moment `since` may not be after
 */
export const parseBackfillStartRequest = (
  body: unknown,
  now: Date,
): BackfillScopeParseResult => {
  const result = backfillStartRequestSchema.safeParse(body);
  if (!result.success) {
    return { ok: false, reason: z.prettifyError(result.error) };
  }
  const scope = result.data;
  if (
    scope.kind === BackfillScopeKind.SINCE &&
    scope.since.getTime() > now.getTime()
  ) {
    return { ok: false, reason: 'since may not be in the future' };
  }
  return { ok: true, scope };
};
