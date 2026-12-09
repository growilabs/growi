// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react';

import type { BasedOnRequest } from './build-based-on-request';
import {
  type SendChatMessage,
  useSendBasedOnRequest,
} from './use-send-based-on-request';

const request: BasedOnRequest = {
  text: 'Please redo the changes. Pages: /a',
  proposalBase: {
    proposalId: 'p1',
    relation: 'follow-up',
    operationKeys: ['k1'],
  },
};

describe('useSendBasedOnRequest', () => {
  it('sends the text as the message and the original in the per-call body', async () => {
    const sendMessage = vi.fn<SendChatMessage>().mockResolvedValue(undefined);
    const { result } = renderHook(() => useSendBasedOnRequest(sendMessage));

    await act(async () => {
      await result.current(request);
    });

    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
      { text: request.text },
      { body: { proposalBase: request.proposalBase } },
    );
  });
});
