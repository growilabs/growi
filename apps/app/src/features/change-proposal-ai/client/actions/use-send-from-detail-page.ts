import { useCallback } from 'react';
import { useTranslation } from 'next-i18next';

import type {
  BasedOnRelation,
  OperationView,
} from '~/features/change-proposal/interfaces';
import { useChatSidebarActions } from '~/features/mastra/client/status/chat-sidebar';

import { useAiRecord } from '../record';
import { buildBasedOnRequest } from '../shared';

/**
 * Sends a follow-up or rework request from the viewer detail page: opens the
 * conversation that made the proposal, or a new one when that conversation was
 * deleted or the proposal has no AI record. Pass null as the proposal id while no
 * button is shown, so the AI record is not fetched.
 */
export const useSendFromDetailPage = (
  proposalId: string | null,
): {
  readonly isReady: boolean;
  readonly send: (
    relation: BasedOnRelation,
    operations: readonly OperationView[],
  ) => void;
} => {
  const { t } = useTranslation();
  const { openChatAndSend } = useChatSidebarActions();
  const { data } = useAiRecord(proposalId);

  const threadId =
    data?.type === 'found' && !data.record.thread.isDeleted
      ? data.record.thread.id
      : undefined;

  const send = useCallback(
    (relation: BasedOnRelation, operations: readonly OperationView[]) => {
      if (proposalId == null) {
        return;
      }
      const { text, proposalBase } = buildBasedOnRequest({
        proposalId,
        relation,
        operations,
        translate: (key, options) => t(key, options),
      });
      openChatAndSend(threadId, { text, body: { proposalBase } });
    },
    [proposalId, threadId, t, openChatAndSend],
  );

  // Other fetch errors keep the button disabled while SWR retries (requirements.md
  // 15.2 sends to a new conversation only for a deleted one or no AI record).
  return { isReady: data != null, send };
};
