import type { JSX } from 'react';
import { useAtomValue } from 'jotai';
import { useTranslation } from 'next-i18next';

import { selectRemainingOperations } from '~/features/change-proposal/client/shared';
import type { ChangeProposalView } from '~/features/change-proposal/interfaces';
import { aiEnabledAtom } from '~/states/server-configurations';

import { useSendFromDetailPage } from './use-send-from-detail-page';

// The viewer's ProposalActionSlotProps; the viewer's barrel does not export it.
type ProposalFollowUpActionProps = { readonly proposal: ChangeProposalView };

export const ProposalFollowUpAction = ({
  proposal,
}: ProposalFollowUpActionProps): JSX.Element | null => {
  const { t } = useTranslation();
  const isAiEnabled = useAtomValue(aiEnabledAtom);
  const remaining = selectRemainingOperations(proposal.operations);
  const isShown = isAiEnabled && remaining.length > 0;
  const { isReady, send } = useSendFromDetailPage(isShown ? proposal.id : null);

  if (!isShown) {
    return null;
  }

  return (
    <button
      type="button"
      className="btn btn-sm btn-outline-secondary"
      disabled={!isReady}
      onClick={() => send('follow-up', remaining)}
    >
      {t('change_proposal_chat.follow_up.button')}
    </button>
  );
};
