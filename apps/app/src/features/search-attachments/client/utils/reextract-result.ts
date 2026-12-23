import { rateLimitErrorCode } from '~/interfaces/errors/rate-limit';

import type { ExtractionOutcome } from '../../interfaces/attachment-search';

type OutcomeKind = ExtractionOutcome['kind'];

export type ReextractResult =
  | { readonly ok: true; readonly kind: OutcomeKind }
  | { readonly ok: false; readonly code: ReextractErrorCode };

export type ReextractErrorCode =
  | 'notfound_or_forbidden'
  | 'reextract_timeout'
  | 'reextract_failed'
  | 'feature_disabled'
  | 'too_many_requests'
  | 'unknown';

const UNKNOWN: ReextractResult = { ok: false, code: 'unknown' };

const OUTCOME_KINDS: Record<OutcomeKind, true> = {
  success: true,
  unsupported: true,
  tooLarge: true,
  timeout: true,
  serviceBusy: true,
  serviceUnreachable: true,
  encrypted: true,
  resourceLimit: true,
  failed: true,
};

const isOutcomeKind = (value: unknown): value is OutcomeKind =>
  typeof value === 'string' && Object.hasOwn(OUTCOME_KINDS, value);

// Server codes that are shown as they are. `internal_server_error` and
// `unauthorized` are deliberately absent: they read as `unknown`.
const SERVER_ERROR_CODES: Readonly<Record<string, ReextractErrorCode>> = {
  notfound_or_forbidden: 'notfound_or_forbidden',
  reextract_timeout: 'reextract_timeout',
  reextract_failed: 'reextract_failed',
  feature_disabled: 'feature_disabled',
  [rateLimitErrorCode.TOO_MANY_REQUESTS]: 'too_many_requests',
};

const codeOf = (error: unknown): string | undefined =>
  typeof error === 'object' &&
  error != null &&
  'code' in error &&
  typeof error.code === 'string'
    ? error.code
    : undefined;

export const toReextractSuccessResult = (body: unknown): ReextractResult => {
  const kind =
    typeof body === 'object' &&
    body != null &&
    'outcome' in body &&
    typeof body.outcome === 'object' &&
    body.outcome != null &&
    'kind' in body.outcome
      ? body.outcome.kind
      : undefined;

  if (!isOutcomeKind(kind)) {
    return UNKNOWN;
  }
  return { ok: true, kind };
};

/** @param rejection what apiv3Post rejects with: the `errors` array of the response body */
export const toReextractErrorResult = (rejection: unknown): ReextractResult => {
  if (!Array.isArray(rejection)) {
    return UNKNOWN;
  }
  for (const error of rejection) {
    const code = codeOf(error);
    if (code != null && Object.hasOwn(SERVER_ERROR_CODES, code)) {
      return { ok: false, code: SERVER_ERROR_CODES[code] };
    }
  }
  return UNKNOWN;
};
