import type { Request } from 'express';
import { validationResult } from 'express-validator';

import { MAX_PROPOSAL_BASE_KEYS } from '~/features/change-proposal-ai/interfaces';
import { MAX_MODEL_KEY_LENGTH } from '~/features/mastra/interfaces/model-key';

import { buildPostMessageValidator } from './post-message-validator';

// Assert the validator's OBSERVABLE contract — which request bodies it accepts and
// rejects — by driving the real express-validator engine over a fake request and
// inspecting validationResult, NOT by introspecting the chain's internal structure
// (which methods it called). Mirrors admin-ai-settings/put-ai-settings.spec.

// Build a minimal Express-like request the express-validator engine accepts. Only
// `body` carries real data; the other locations are present so the engine can
// traverse them without throwing.
const buildRequest = (body: Record<string, unknown>): Request =>
  ({
    body,
    cookies: {},
    headers: {},
    params: {},
    query: {},
  }) as unknown as Request;

// validateUIMessages is injected into the validator; default to a resolving stub
// (any messages accepted), and pass a rejecting stub to simulate a malformed
// messages payload. Returns whether the engine accumulated errors and which fields
// failed.
const runValidators = async (
  body: Record<string, unknown>,
  validateUIMessages: (input: { messages: unknown }) => Promise<unknown> = vi
    .fn()
    .mockResolvedValue(undefined),
): Promise<{ hasErrors: boolean; failedFields: string[] }> => {
  const req = buildRequest(body);
  const validators = buildPostMessageValidator(validateUIMessages);
  await Promise.all(validators.map((chain) => chain.run(req)));
  const result = validationResult(req);
  return {
    hasErrors: !result.isEmpty(),
    failedFields: result.array().map((e) => e.param),
  };
};

const VALID_UUID = '123e4567-e89b-12d3-a456-426614174000';
const VALID_MESSAGES = [{ id: '1', role: 'user', parts: [] }];

describe('buildPostMessageValidator', () => {
  describe('threadId', () => {
    it('accepts a valid UUID', async () => {
      const { hasErrors } = await runValidators({
        threadId: VALID_UUID,
        messages: VALID_MESSAGES,
      });
      expect(hasErrors).toBe(false);
    });

    it('accepts an omitted threadId (optional)', async () => {
      const { hasErrors } = await runValidators({ messages: VALID_MESSAGES });
      expect(hasErrors).toBe(false);
    });

    it('rejects a non-UUID threadId', async () => {
      const { hasErrors, failedFields } = await runValidators({
        threadId: 'not-a-uuid',
        messages: VALID_MESSAGES,
      });
      expect(hasErrors).toBe(true);
      expect(failedFields).toContain('threadId');
    });
  });

  describe('modelKey (Req 4.3, 4.6)', () => {
    it('accepts a string modelKey', async () => {
      const { hasErrors } = await runValidators({
        modelKey: 'openai/gpt-4o',
        messages: VALID_MESSAGES,
      });
      expect(hasErrors).toBe(false);
    });

    it('accepts an omitted modelKey (optional — the server rounds to the default)', async () => {
      const { hasErrors } = await runValidators({ messages: VALID_MESSAGES });
      expect(hasErrors).toBe(false);
    });

    it('rejects a non-string modelKey', async () => {
      const { hasErrors, failedFields } = await runValidators({
        modelKey: 123,
        messages: VALID_MESSAGES,
      });
      expect(hasErrors).toBe(true);
      expect(failedFields).toContain('modelKey');
    });

    it('accepts a modelKey at the maximum length', async () => {
      const { hasErrors } = await runValidators({
        modelKey: 'a'.repeat(MAX_MODEL_KEY_LENGTH),
        messages: VALID_MESSAGES,
      });
      expect(hasErrors).toBe(false);
    });

    it('rejects an over-length modelKey (defensive cap so an unbounded value is not logged verbatim)', async () => {
      const { hasErrors, failedFields } = await runValidators({
        modelKey: 'a'.repeat(MAX_MODEL_KEY_LENGTH + 1),
        messages: VALID_MESSAGES,
      });
      expect(hasErrors).toBe(true);
      expect(failedFields).toContain('modelKey');
    });
  });

  describe('messages', () => {
    it('delegates messages validation to the injected validateUIMessages', async () => {
      const validateUIMessages = vi.fn().mockResolvedValue(undefined);
      await runValidators({ messages: VALID_MESSAGES }, validateUIMessages);

      expect(validateUIMessages).toHaveBeenCalledWith({
        messages: VALID_MESSAGES,
      });
    });

    it('rejects when validateUIMessages reports the messages are invalid', async () => {
      const validateUIMessages = vi
        .fn()
        .mockRejectedValue(new Error('invalid messages'));
      const { hasErrors, failedFields } = await runValidators(
        { messages: 'not-a-message-array' },
        validateUIMessages,
      );

      expect(hasErrors).toBe(true);
      expect(failedFields).toContain('messages');
    });
  });

  describe('proposalBase (Req 13.2, 13.4, 14.2)', () => {
    const VALID_BASE = {
      proposalId: '507f1f77bcf86cd799439011',
      relation: 'follow-up',
      operationKeys: ['key-1'],
    };

    const failedFieldsFor = async (proposalBase: unknown) => {
      const { failedFields } = await runValidators({
        messages: VALID_MESSAGES,
        proposalBase,
      });
      return failedFields;
    };

    it('accepts a request without proposalBase', async () => {
      const { hasErrors } = await runValidators({ messages: VALID_MESSAGES });
      expect(hasErrors).toBe(false);
    });

    it.each([
      ['follow-up', VALID_BASE],
      ['rework', { ...VALID_BASE, relation: 'rework' }],
      [
        'the maximum number of operation keys',
        {
          ...VALID_BASE,
          operationKeys: Array.from(
            { length: MAX_PROPOSAL_BASE_KEYS },
            (_, i) => `key-${i}`,
          ),
        },
      ],
    ])('accepts a well-formed proposalBase (%s)', async (_label, base) => {
      expect(await failedFieldsFor(base)).toEqual([]);
    });

    it.each([
      ['a non-object', 'not-an-object'],
      ['null', null],
      ['an array', [VALID_BASE]],
      ['a non-ObjectId proposalId', { ...VALID_BASE, proposalId: 'abc' }],
      ['a missing proposalId', { ...VALID_BASE, proposalId: undefined }],
      [
        'an array proposalId',
        { ...VALID_BASE, proposalId: [VALID_BASE.proposalId, { $ne: null }] },
      ],
      ['an unknown relation', { ...VALID_BASE, relation: 'revert' }],
      ['a missing relation', { ...VALID_BASE, relation: undefined }],
      ['an array relation', { ...VALID_BASE, relation: ['rework', 'evil'] }],
      ['no operation keys', { ...VALID_BASE, operationKeys: [] }],
      ['a missing operationKeys', { ...VALID_BASE, operationKeys: undefined }],
      ['a non-array operationKeys', { ...VALID_BASE, operationKeys: 'key-1' }],
      [
        'more operation keys than the maximum',
        {
          ...VALID_BASE,
          operationKeys: Array.from(
            { length: MAX_PROPOSAL_BASE_KEYS + 1 },
            (_, i) => `key-${i}`,
          ),
        },
      ],
      ['a non-string operation key', { ...VALID_BASE, operationKeys: [1] }],
    ])('rejects proposalBase with %s', async (_label, base) => {
      const failedFields = await failedFieldsFor(base);
      expect(failedFields.length).toBeGreaterThan(0);
      expect(failedFields.every((f) => f.startsWith('proposalBase'))).toBe(
        true,
      );
    });
  });

  describe('assistant-independent contract', () => {
    it('ignores a legacy aiAssistantId in the body (neither required nor validated)', async () => {
      // No field is declared for aiAssistantId, so its presence must not fail the
      // request and it is never required — the endpoint is assistant-independent.
      const { hasErrors } = await runValidators({
        messages: VALID_MESSAGES,
        aiAssistantId: 'legacy-assistant-id',
      });
      expect(hasErrors).toBe(false);
    });
  });
});
