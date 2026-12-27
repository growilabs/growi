import { type JSX, useState } from 'react';
import { useTranslation } from 'next-i18next';

import type { ChangeProposalView, OperationView } from '../../../../interfaces';
import {
  type DecisionRole,
  selectApprovableOperations,
  selectPendingOperations,
  selectSwitchablePerPageNotifications,
} from '../../domain';
import type { ProposalDecision } from '../../stores/use-proposal-decision';
import { DecisionButton } from '../DecisionButton';
import { ConfirmOperationsModal } from './ConfirmOperationsModal';
import { DecisionFailureMessage } from './DecisionFailureMessage';
import { PerPageNotificationsSwitch } from './PerPageNotificationsSwitch';

import styles from './DecisionPanel.module.scss';

type DecisionPanelProps = {
  readonly proposal: ChangeProposalView;
  readonly role: DecisionRole;
  readonly decision: ProposalDecision;
};

// None is applied yet, so a move is still at its original path.
const toConfirmTarget = ({ key, page, path, fromPath }: OperationView) => ({
  key,
  path: page?.path ?? path ?? fromPath,
});

const WholeDecisions = ({
  proposal,
  role,
  decision,
}: DecisionPanelProps): JSX.Element => {
  const { t } = useTranslation();
  const { isBusy, approve, discard } = decision;
  const [confirming, setConfirming] = useState<
    'approve-all' | 'discard' | null
  >(null);

  const close = (): void => {
    setConfirming(null);
  };

  // Closes first: the outcome is shown on the page, which the dialog would hide.
  const closeAnd = (send: () => Promise<void>) => (): void => {
    close();
    send();
  };

  // Core decides the targets when it receives the request, so the lists follow
  // the current proposal instead of the moment the button was pressed.
  return (
    <div className={styles.actions}>
      <DecisionButton
        className="btn-primary"
        isBusy={isBusy}
        onClick={() => setConfirming('approve-all')}
      >
        {t('change_proposal_viewer.decision.approve_all')}
      </DecisionButton>
      <ConfirmOperationsModal
        isOpen={confirming === 'approve-all'}
        title={t('change_proposal_viewer.decision.approve_all_confirm.title')}
        description={t(
          'change_proposal_viewer.decision.approve_all_confirm.description',
        )}
        targets={selectApprovableOperations(proposal.operations).map(
          toConfirmTarget,
        )}
        confirmLabel={t('change_proposal_viewer.decision.approve_all')}
        confirmKind="primary"
        isSending={isBusy}
        onCancel={close}
        onConfirm={closeAnd(() => approve('all'))}
      />
      {role === 'requester' && (
        <>
          <DecisionButton
            className="btn-outline-neutral-secondary text-body"
            isBusy={isBusy}
            onClick={() => setConfirming('discard')}
          >
            {t('change_proposal_viewer.decision.discard')}
          </DecisionButton>
          <ConfirmOperationsModal
            isOpen={confirming === 'discard'}
            title={t('change_proposal_viewer.decision.discard_confirm.title')}
            description={t(
              'change_proposal_viewer.decision.discard_confirm.description',
            )}
            targets={selectPendingOperations(proposal.operations).map(
              toConfirmTarget,
            )}
            confirmLabel={t('change_proposal_viewer.decision.discard')}
            confirmKind="danger"
            isSending={isBusy}
            onCancel={close}
            onConfirm={closeAnd(discard)}
          />
        </>
      )}
    </div>
  );
};

export const DecisionPanel = ({
  proposal,
  role,
  decision,
}: DecisionPanelProps): JSX.Element | null => {
  const { t } = useTranslation();
  const hasApprovable =
    selectApprovableOperations(proposal.operations).length > 0;
  const notifications = selectSwitchablePerPageNotifications(proposal, role);
  const { isBusy, failure } = decision;

  if (!hasApprovable && notifications == null && failure == null) {
    return null;
  }

  return (
    <div className={styles.panel}>
      {failure != null && <DecisionFailureMessage failure={failure} />}
      {hasApprovable && (
        <WholeDecisions proposal={proposal} role={role} decision={decision} />
      )}
      {notifications != null && (
        <PerPageNotificationsSwitch
          value={notifications.value}
          decision={decision}
        />
      )}
      {isBusy && (
        <span
          className={`spinner-border spinner-border-sm text-secondary ${styles.busy}`}
          role="status"
        >
          <span className="visually-hidden">{t('Loading')}</span>
        </span>
      )}
    </div>
  );
};
