import { body, type ValidationChain } from 'express-validator';

import type { BasedOnRelation } from '~/features/change-proposal/interfaces';
import { MAX_PROPOSAL_BASE_KEYS } from '~/features/change-proposal-ai/interfaces';
import { MAX_MODEL_KEY_LENGTH } from '~/features/mastra/interfaces/model-key';

// Signature of `validateUIMessages` from the `ai` package, injected by the
// caller so this module stays free of the `ai` runtime dependency (and remains
// unit-testable in isolation).
type ValidateUIMessages = (input: { messages: unknown }) => Promise<unknown>;

const BASED_ON_RELATIONS: readonly BasedOnRelation[] = ['follow-up', 'rework'];

const hasProposalBase = body('proposalBase').exists();

// Build the validator chain for POST /_api/v3/mastra/message.
//
// The endpoint is assistant-independent: it does NOT accept or require an
// `aiAssistantId`. A legacy `aiAssistantId` present in the body is simply
// ignored because no field is declared for it.
export const buildPostMessageValidator = (
  validateUIMessages: ValidateUIMessages,
): ValidationChain[] => [
  body('threadId')
    .isUUID()
    .optional()
    .withMessage('threadId must be a valid UUID'),

  // Per-request model selection (Req 4.3, 4.6). Optional: when omitted the server
  // rounds to the default model. The value is NOT trusted here — the semantic
  // allow-list check lives in resolveEffectiveModelKey (run once by the post-message
  // handler, then idempotently by resolveMastraModel), so this only rejects a
  // non-string shape (single-checkpoint principle: no semantic validation here). A
  // length cap is applied as a defensive bound: an out-of-allowlist key is logged
  // verbatim by resolveEffectiveModelKey, so an unbounded string would bloat the
  // logs on every request — real model keys are far shorter (MAX_MODEL_KEY_LENGTH).
  body('modelKey')
    .optional()
    .isString()
    .withMessage('modelKey must be a string')
    .isLength({ max: MAX_MODEL_KEY_LENGTH })
    .withMessage(`modelKey must be at most ${MAX_MODEL_KEY_LENGTH} characters`),

  body('messages').custom(async (data) => {
    await validateUIMessages({ messages: data });
  }),

  // Only the shape is checked here; whether the original belongs to the sender
  // and its operations are eligible is left to core (design.md post-message).
  body('proposalBase')
    .optional()
    .isObject({ strict: true })
    .withMessage('proposalBase must be an object'),
  // isMongoId / isIn check only the first element of an array value
  body('proposalBase.proposalId')
    .if(hasProposalBase)
    .isString()
    .bail()
    .isMongoId()
    .withMessage('proposalBase.proposalId must be an ObjectId'),
  body('proposalBase.relation')
    .if(hasProposalBase)
    .isString()
    .bail()
    .isIn(BASED_ON_RELATIONS)
    .withMessage(
      `proposalBase.relation must be one of ${BASED_ON_RELATIONS.join(', ')}`,
    ),
  body('proposalBase.operationKeys')
    .if(hasProposalBase)
    .isArray({ min: 1, max: MAX_PROPOSAL_BASE_KEYS })
    .withMessage(
      `proposalBase.operationKeys must have 1 to ${MAX_PROPOSAL_BASE_KEYS} keys`,
    ),
  body('proposalBase.operationKeys.*')
    .if(hasProposalBase)
    .isString()
    .withMessage('proposalBase.operationKeys must be strings'),
];
