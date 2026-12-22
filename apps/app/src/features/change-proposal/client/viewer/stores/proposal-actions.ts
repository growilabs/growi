import { isErrorV3 } from '@growi/core/dist/models';

import { apiv3Post, apiv3Put } from '~/client/util/apiv3-client';
import { mutateRecentlyUpdated } from '~/stores/page-listing';

import type { RevertRequestBody, RevertResult } from '../../../interfaces';
import { REVERT_REQUEST_ERROR_CODES } from '../../../interfaces';
import {
  getChangeProposalDetailKey,
  refetchChangeProposal,
} from './use-swrx-change-proposal';
import { mutateAllRevisionMarks } from './use-swrx-revision-marks';

export type RevertActionResult =
  | { readonly type: 'done'; readonly result: RevertResult }
  | { readonly type: 'refused' }
  // Also an answer without a result: whether the pages were reverted is unknown.
  | { readonly type: 'no-response' };

export type RevertRequestResult =
  | { readonly type: 'sent' }
  | {
      readonly type: 'error';
      readonly code:
        | 'not-found'
        | 'message-too-long'
        | 'recently-requested'
        | 'own-proposal'
        | 'requester-unavailable'
        | 'unknown';
    };

export type DecisionFailureReason =
  | 'not-found'
  | 'not-open'
  | 'not-allowed'
  | 'unknown';

export type DecisionActionResult =
  | { readonly type: 'done' }
  | { readonly type: 'refused'; readonly reason: DecisionFailureReason }
  | { readonly type: 'no-response' };

const API_CODE_NOT_FOUND = 'notfound';
const API_CODE_VALIDATION = 'validation_failed';
const API_CODE_NOT_OPEN = 'not_open';
const API_CODE_USER_NOT_ALLOWED = 'user_not_allowed';

// apiv3Post rejects with the response's `errors` array, not an Error, and drops the HTTP status.
const extractErrorCodes = (err: unknown): readonly string[] =>
  Array.isArray(err)
    ? err.filter((item) => isErrorV3(item)).map((item) => item.code)
    : [];

// A request that got no response also rejects with an array: an empty one.
const isAnswered = (err: unknown): boolean => extractErrorCodes(err).length > 0;

const REQUEST_ERROR_CODES: ReadonlyArray<
  readonly [string, Extract<RevertRequestResult, { type: 'error' }>['code']]
> = [
  [API_CODE_NOT_FOUND, 'not-found'],
  [API_CODE_VALIDATION, 'message-too-long'],
  [REVERT_REQUEST_ERROR_CODES.recentlySent, 'recently-requested'],
  [REVERT_REQUEST_ERROR_CODES.ownProposal, 'own-proposal'],
  [REVERT_REQUEST_ERROR_CODES.requesterUnavailable, 'requester-unavailable'],
];

const DECISION_ERROR_REASONS: ReadonlyArray<
  readonly [string, DecisionFailureReason]
> = [
  [API_CODE_NOT_FOUND, 'not-found'],
  [API_CODE_NOT_OPEN, 'not-open'],
  [API_CODE_USER_NOT_ALLOWED, 'not-allowed'],
];

export const revertOperations = async (
  proposalId: string,
  operationKeys: readonly string[],
): Promise<RevertActionResult> => {
  try {
    const res = await apiv3Post<{ result?: RevertResult }>(
      `${getChangeProposalDetailKey(proposalId)}/revert`,
      { operationKeys },
    );
    if (res.data.result == null) {
      return { type: 'no-response' };
    }
    return { type: 'done', result: res.data.result };
  } catch (err) {
    return isAnswered(err) ? { type: 'refused' } : { type: 'no-response' };
  }
};

export const refreshAfterPageChange = async (
  proposalId: string,
): Promise<void> => {
  await Promise.all([
    refetchChangeProposal(proposalId),
    mutateRecentlyUpdated(),
    mutateAllRevisionMarks(),
  ]);
};

export const sendRevertRequest = async (
  proposalId: string,
  message: string,
): Promise<RevertRequestResult> => {
  const body: RevertRequestBody = { message };
  try {
    await apiv3Post(
      `${getChangeProposalDetailKey(proposalId)}/revert-request`,
      body,
    );
    return { type: 'sent' };
  } catch (err) {
    const codes = extractErrorCodes(err);
    const matched = REQUEST_ERROR_CODES.find(([apiCode]) =>
      codes.includes(apiCode),
    );
    return { type: 'error', code: matched?.[1] ?? 'unknown' };
  }
};

const toDecisionResult = async (
  request: Promise<unknown>,
): Promise<DecisionActionResult> => {
  try {
    await request;
    return { type: 'done' };
  } catch (err) {
    if (!isAnswered(err)) {
      return { type: 'no-response' };
    }
    const codes = extractErrorCodes(err);
    const matched = DECISION_ERROR_REASONS.find(([apiCode]) =>
      codes.includes(apiCode),
    );
    return { type: 'refused', reason: matched?.[1] ?? 'unknown' };
  }
};

export const approveOperations = (
  proposalId: string,
  target: readonly string[] | 'all',
): Promise<DecisionActionResult> =>
  toDecisionResult(
    apiv3Post(
      `${getChangeProposalDetailKey(proposalId)}/approve`,
      target === 'all' ? {} : { operationKeys: target },
    ),
  );

export const skipOperations = (
  proposalId: string,
  operationKeys: readonly string[],
): Promise<DecisionActionResult> =>
  toDecisionResult(
    apiv3Post(`${getChangeProposalDetailKey(proposalId)}/skip`, {
      operationKeys,
    }),
  );

export const discardProposal = (
  proposalId: string,
): Promise<DecisionActionResult> =>
  toDecisionResult(
    apiv3Post(`${getChangeProposalDetailKey(proposalId)}/discard`),
  );

export const setPerPageNotifications = (
  proposalId: string,
  enabled: boolean,
): Promise<DecisionActionResult> =>
  toDecisionResult(
    apiv3Put(
      `${getChangeProposalDetailKey(proposalId)}/per-page-notifications`,
      { enabled },
    ),
  );
