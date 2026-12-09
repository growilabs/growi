import type { HoldReason } from '../../interfaces';

// Every key below is listed in i18next.config.ts extract.preservePatterns.

export const HOLD_REASON_LABEL_KEYS = {
  'ai-suggested-target': 'change_proposal_chat.hold_reason.ai_suggested_target',
  'narrower-read': 'change_proposal_chat.hold_reason.narrower_read',
  'read-record-incomplete':
    'change_proposal_chat.hold_reason.read_record_incomplete',
} as const satisfies Record<HoldReason, string>;

// The refusal codes of POST /change-proposal-ai/drafts/:id/confirm (server/routes/respond-with-draft-error.ts)
// that have their own message. needs_reconfirmation is answered by showing the new list instead.
type ConfirmErrorCode =
  | 'notfound'
  | 'not_held'
  | 'acknowledgement_required'
  | 'invalid_selection'
  | 'input_rejected'
  | 'feature_disabled'
  | 'daily_limit_reached'
  | 'target_unavailable'
  | 'base_revision_changed'
  | 'user_not_allowed'
  | 'based_on_unavailable'
  | 'based_on_operation_not_eligible'
  | 'core_unexpected_error';

const CONFIRM_ERROR_LABEL_KEYS = {
  notfound: 'change_proposal_chat.confirm_error.notfound',
  not_held: 'change_proposal_chat.confirm_error.not_held',
  acknowledgement_required:
    'change_proposal_chat.confirm_error.acknowledgement_required',
  invalid_selection: 'change_proposal_chat.confirm_error.invalid_selection',
  input_rejected: 'change_proposal_chat.confirm_error.input_rejected',
  feature_disabled: 'change_proposal_chat.confirm_error.feature_disabled',
  daily_limit_reached: 'change_proposal_chat.confirm_error.daily_limit_reached',
  target_unavailable: 'change_proposal_chat.confirm_error.target_unavailable',
  base_revision_changed:
    'change_proposal_chat.confirm_error.base_revision_changed',
  user_not_allowed: 'change_proposal_chat.confirm_error.user_not_allowed',
  based_on_unavailable:
    'change_proposal_chat.confirm_error.based_on_unavailable',
  based_on_operation_not_eligible:
    'change_proposal_chat.confirm_error.based_on_operation_not_eligible',
  core_unexpected_error:
    'change_proposal_chat.confirm_error.core_unexpected_error',
} as const satisfies Record<ConfirmErrorCode, string>;

const isKnownConfirmError = (code: string): code is ConfirmErrorCode =>
  Object.hasOwn(CONFIRM_ERROR_LABEL_KEYS, code);

export const confirmErrorLabelKeyOf = (
  code: string | undefined,
): string | undefined =>
  code != null && isKnownConfirmError(code)
    ? CONFIRM_ERROR_LABEL_KEYS[code]
    : undefined;
