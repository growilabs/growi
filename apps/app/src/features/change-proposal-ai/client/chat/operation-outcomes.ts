import {
  OPERATION_REASON_LABEL_KEYS,
  OPERATION_STATUS_LABEL_KEYS,
  REVERT_REFUSAL_REASON_LABEL_KEYS,
} from '~/features/change-proposal/client/shared';
import type {
  ApplyResult,
  RevertResult,
} from '~/features/change-proposal/interfaces';

// What the last approve or revert answered for one operation, shown on the row holding its key.
export type OperationOutcome = {
  readonly labelKey: string;
  readonly reasonKey?: string;
};

export const outcomesOfApply = (
  result: ApplyResult,
): ReadonlyMap<string, OperationOutcome> =>
  new Map(
    (result.results ?? []).map(({ key, status, reason }) => [
      key,
      {
        labelKey: OPERATION_STATUS_LABEL_KEYS[status],
        reasonKey:
          reason == null ? undefined : OPERATION_REASON_LABEL_KEYS[reason],
      },
    ]),
  );

const outcomeOfRevert = (
  operation: RevertResult['operations'][number],
): OperationOutcome => {
  switch (operation.outcome) {
    case 'reverted':
      return { labelKey: OPERATION_STATUS_LABEL_KEYS.reverted };
    case 'revert-refused':
      return {
        labelKey: OPERATION_STATUS_LABEL_KEYS['revert-refused'],
        reasonKey: REVERT_REFUSAL_REASON_LABEL_KEYS[operation.reason],
      };
    case 'skipped':
      return {
        labelKey: OPERATION_STATUS_LABEL_KEYS.skipped,
        reasonKey: OPERATION_REASON_LABEL_KEYS[operation.reason],
      };
  }
};

export const outcomesOfRevert = (
  result: RevertResult,
): ReadonlyMap<string, OperationOutcome> =>
  new Map(result.operations.map((op) => [op.key, outcomeOfRevert(op)]));

// The refusal codes core's write routes answer with (change-proposal/server/routes/write-access.ts).
// Listed in i18next.config.ts extract.preservePatterns.
type CoreActionErrorCode = 'notfound' | 'not_open' | 'user_not_allowed';

const ACTION_ERROR_LABEL_KEYS = {
  notfound: 'change_proposal_chat.action_error.notfound',
  not_open: 'change_proposal_chat.action_error.not_open',
  user_not_allowed: 'change_proposal_chat.action_error.user_not_allowed',
} as const satisfies Record<CoreActionErrorCode, string>;

const isKnownActionError = (code: string): code is CoreActionErrorCode =>
  Object.hasOwn(ACTION_ERROR_LABEL_KEYS, code);

export const actionErrorLabelKeyOf = (
  code: string | undefined,
): string | undefined =>
  code != null && isKnownActionError(code)
    ? ACTION_ERROR_LABEL_KEYS[code]
    : undefined;
