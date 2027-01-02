import type { JSX } from 'react';
import { useAtomValue } from 'jotai';
import { useTranslation } from 'next-i18next';

import {
  BASED_ON_ELIGIBLE_STATUSES,
  type ChangeProposalView,
  type OperationView,
} from '~/features/change-proposal/interfaces';
import { aiEnabledAtom } from '~/states/server-configurations';

import { useSendFromDetailPage } from './use-send-from-detail-page';

// The viewer's OperationActionSlotProps; the viewer's barrel does not export it.
type OperationReworkActionProps = {
  readonly proposal: ChangeProposalView;
  readonly operation: OperationView;
};

export const OperationReworkAction = ({
  proposal,
  operation,
}: OperationReworkActionProps): JSX.Element | null => {
  const { t } = useTranslation();
  const isAiEnabled = useAtomValue(aiEnabledAtom);
  const isShown =
    isAiEnabled && BASED_ON_ELIGIBLE_STATUSES.rework.includes(operation.status);
  const { isReady, send } = useSendFromDetailPage(isShown ? proposal.id : null);

  if (!isShown) {
    return null;
  }

  return (
    <button
      type="button"
      className="btn btn-sm btn-outline-secondary"
      disabled={!isReady}
      onClick={() => send('rework', [operation])}
    >
      {t('change_proposal_chat.rework.button')}
    </button>
  );
};
