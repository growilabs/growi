import { useCallback } from 'react';

import type { BasedOn } from '~/features/change-proposal/interfaces';

import type { BasedOnRequest } from './build-based-on-request';

// The part of the chat's sendMessage this feature uses, typed here because the
// feature does not import the AI SDK (design.md Allowed Dependencies).
export type SendChatMessage = (
  message: { readonly text: string },
  options: { readonly body: { readonly proposalBase: BasedOn } },
) => Promise<void>;

/**
 * Sends a follow-up or rework request to the thread the chat shows. The original goes
 * in the per-call body, which the chat transport forwards to the chat API.
 */
export const useSendBasedOnRequest = (
  sendMessage: SendChatMessage,
): ((request: BasedOnRequest) => Promise<void>) =>
  useCallback(
    (request: BasedOnRequest) =>
      sendMessage(
        { text: request.text },
        { body: { proposalBase: request.proposalBase } },
      ),
    [sendMessage],
  );
