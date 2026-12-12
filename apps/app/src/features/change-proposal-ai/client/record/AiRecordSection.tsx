import type { JSX } from 'react';
import { useAtomValue } from 'jotai';
import { useTranslation } from 'next-i18next';

import { useChatSidebarActions } from '~/features/mastra/client/status/chat-sidebar';
import { aiEnabledAtom } from '~/states/server-configurations';

import { useAiRecord } from './use-ai-record';

type AiRecordSectionProps = { readonly proposalId: string };

export const AiRecordSection = ({
  proposalId,
}: AiRecordSectionProps): JSX.Element | null => {
  const { t } = useTranslation();
  const isAiEnabled = useAtomValue(aiEnabledAtom);
  const { openChat } = useChatSidebarActions();
  const { data, error } = useAiRecord(proposalId);

  if (error != null) {
    return (
      <p className="text-danger">
        {t('change_proposal_chat.record.load_failed')}
      </p>
    );
  }
  if (data == null || data.type === 'not-found') {
    return null;
  }

  const { record } = data;

  return (
    <section>
      <h2 className="h6">{t('change_proposal_chat.record.heading')}</h2>
      <p className="mb-1">{record.summary}</p>
      <p className="text-muted small mb-2">
        {t('change_proposal_viewer.detail.model')}: {record.modelLabel}
      </p>
      {record.readPages.length > 0 && (
        <>
          <h3 className="h6">{t('change_proposal_chat.record.read_pages')}</h3>
          <ul>
            {record.readPages.map((page) => (
              <li key={page.id}>
                <a href={`/${page.id}`}>{page.path}</a>
              </li>
            ))}
          </ul>
        </>
      )}
      {record.thread.isDeleted ? (
        <p className="text-muted small mb-0">
          {t('change_proposal_chat.record.conversation_deleted')}
        </p>
      ) : (
        isAiEnabled && (
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary"
            onClick={() => openChat(record.thread.id)}
          >
            {t('change_proposal_chat.record.open_conversation')}
          </button>
        )
      )}
    </section>
  );
};
