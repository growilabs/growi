import { ErrorV3 } from '@growi/core/dist/models';

import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';

import type { ReconcileSubmitResult } from '../services/reconcile';

type RejectedResult = Extract<ReconcileSubmitResult, { status: 'rejected' }>;

const REJECT_REASON_TO_HTTP_STATUS: Record<RejectedResult['reason'], number> = {
  'invalid-target': 400,
  'bootstrap-not-done': 409,
  'page-count-exceeds-user-limit': 422,
  'page-count-exceeds-admin-limit': 422,
  'user-concurrency-limit': 429,
  'system-concurrency-limit': 429,
  'instruction-write-failed': 503,
};

/**
 * Answers a rejected reconcile request in the apiv3 error format. The reason is
 * the error code, which the client maps to its message.
 */
export const respondReconcileRejected = (
  res: ApiV3Response,
  result: RejectedResult,
): void => {
  res.apiv3Err(
    new ErrorV3(
      `Reconcile rejected: ${result.reason}`,
      result.reason,
      undefined,
      result,
    ),
    REJECT_REASON_TO_HTTP_STATUS[result.reason],
  );
};
