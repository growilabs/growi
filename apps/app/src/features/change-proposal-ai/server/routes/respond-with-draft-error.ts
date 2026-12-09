import { ErrorV3 } from '@growi/core/dist/models';

import type { ServiceError } from '~/features/change-proposal/server';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';

import type { DraftError } from '../services/held-draft-service';

// Missing, hidden and not-the-requester all share this body (rules/page-write-action-403-404.md).
export const notFound = (): ErrorV3 => new ErrorV3('Not found', 'notfound');

// design.md「core の誤りの対応表」; the satisfies clause fails the type check when core
// adds a ServiceError with no answer here.
const CORE_ERROR_RESPONSES = {
  'input-rejected': {
    status: 400,
    code: 'input_rejected',
    message: 'The change proposal was rejected',
  },
  'feature-disabled': {
    status: 400,
    code: 'feature_disabled',
    message: 'Change proposals are disabled',
  },
  'daily-limit-reached': {
    status: 400,
    code: 'daily_limit_reached',
    message: 'The daily limit of change proposals is reached',
  },
  'target-unavailable': {
    status: 409,
    code: 'target_unavailable',
    message: 'The target page is not available',
  },
  'base-revision-mismatch': {
    status: 409,
    code: 'base_revision_changed',
    message: 'The page has changed',
  },
  'user-not-allowed': {
    status: 403,
    code: 'user_not_allowed',
    message: 'This user may not create change proposals',
  },
  'based-on-unavailable': {
    status: 409,
    code: 'based_on_unavailable',
    message: 'The original change proposal is no longer available',
  },
  'based-on-operation-not-eligible': {
    status: 409,
    code: 'based_on_operation_not_eligible',
    message: 'The original change proposal has changed',
  },
  'not-found': {
    status: 500,
    code: 'core_unexpected_error',
    message: 'Unexpected change proposal error',
  },
  'not-open': {
    status: 500,
    code: 'core_unexpected_error',
    message: 'Unexpected change proposal error',
  },
  'reviewers-disabled': {
    status: 500,
    code: 'core_unexpected_error',
    message: 'Unexpected change proposal error',
  },
  'reviewer-not-found': {
    status: 500,
    code: 'core_unexpected_error',
    message: 'Unexpected change proposal error',
  },
} as const satisfies Record<
  ServiceError['code'],
  { status: number; code: string; message: string }
>;

// The original's key (based-on-operation-not-eligible) is never passed on.
const coreErrorArgs = (
  error: ServiceError,
  operationKey: string | undefined,
): Record<string, unknown> => ({
  ...(operationKey == null ? {} : { operationKey }),
  ...(error.code === 'input-rejected' ? { detail: error.rejection.code } : {}),
  ...(error.code === 'daily-limit-reached' ? { max: error.max } : {}),
});

export const respondWithDraftError = (
  res: ApiV3Response,
  error: DraftError,
): unknown => {
  switch (error.code) {
    case 'not-found':
      return res.apiv3Err(notFound(), 404);
    case 'not-held':
      return res.apiv3Err(
        new ErrorV3('The draft is no longer held', 'not_held'),
        409,
      );
    case 'acknowledgement-required':
      return res.apiv3Err(
        new ErrorV3(
          'The narrower reads must be acknowledged',
          'acknowledgement_required',
        ),
        400,
      );
    case 'needs-reconfirmation':
      return res.apiv3Err(
        new ErrorV3(
          'New narrower reads were found',
          'needs_reconfirmation',
          undefined,
          { narrowerReadPages: error.narrowerReadPages },
        ),
        409,
      );
    case 'invalid-selection':
      return res.apiv3Err(
        new ErrorV3('The selection is not valid', 'invalid_selection'),
        400,
      );
    case 'core-rejected': {
      const { status, code, message } = CORE_ERROR_RESPONSES[error.error.code];
      const args = coreErrorArgs(error.error, error.operationKey);
      return res.apiv3Err(
        new ErrorV3(
          message,
          code,
          undefined,
          Object.keys(args).length === 0 ? undefined : args,
        ),
        status,
      );
    }
  }
};
