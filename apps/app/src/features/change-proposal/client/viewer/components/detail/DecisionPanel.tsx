import { type JSX, useState } from 'react';
import { useTranslation } from 'next-i18next';

import type { ChangeProposalView, OperationView } from '../../../../interfaces';
import {
  type DecisionRole,
  selectApprovableOperations,
  selectSwitchablePerPageNotifications,
} from '../../domain';
import type { ProposalDecision } from '../../stores/use-proposal-decision';
import { ConfirmOperationsModal } from './ConfirmOperationsModal';
import { DecisionFailureMessage } from './DecisionFailureMessage';
import { PerPageNotificationsSwitch } from './PerPageNotificationsSwitch';

import styles from './DecisionPanel.module.scss';

type DecisionPanelProps = {
  readonly proposal: ChangeProposalView;
  readonly role: DecisionRole;
  readonly decision: ProposalDecision;
};

type WholeDecisionsProps = {
  readonly approvable: readonly OperationView[];
  readonly role: DecisionRole;
  readonly decision: ProposalDecision;
};

type Confirmation = {
  readonly action: 'approve-all' | 'discard';
  // The operations shown when the button was pressed.
  readonly targets: readonly { readonly key: string; readonly path?: string }[];
};

const WholeDecisions = ({
  approvable,
  role,
  decision,
}: WholeDecisionsProps): JSX.Element => {
  const { t } = useTranslation();
  const { isBusy, approve, discard } = decision;
  // Kept while the dialog fades out, so whether it is open is kept apart.
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [isConfirming, setIsConfirming] = useState(false);

  const open = (action: Confirmation['action']): void => {
    setConfirmation({
      action,
      // Not yet applied, so a move is still at its current path.
      targets: approvable.map(({ key, page, path }) => ({
        key,
        path: page?.path ?? path,
      })),
    });
    setIsConfirming(true);
  };

  const close = (): void => {
    setIsConfirming(false);
  };

  // Closes first: the outcome is shown on the page, which the dialog would hide.
  const confirmWith = (send: () => Promise<void>) => (): void => {
    // The button can still be pressed while the dialog fades out.
    if (!isConfirming) {
      return;
    }
    close();
    send();
  };

  return (
    <div className={styles.actions}>
      <button
        type="button"
        className="btn btn-primary"
        disabled={isBusy}
        onClick={() => open('approve-all')}
      >
        {t('change_proposal_viewer.decision.approve_all')}
      </button>
      {role === 'requester' && (
        <button
          type="button"
          className="btn btn-outline-neutral-secondary text-body"
          disabled={isBusy}
          onClick={() => open('discard')}
        >
          {t('change_proposal_viewer.decision.discard')}
        </button>
      )}
      {isBusy && (
        <span
          className="spinner-border spinner-border-sm text-secondary"
          role="status"
        >
          <span className="visually-hidden">{t('Loading')}</span>
        </span>
      )}
      {confirmation?.action === 'approve-all' && (
        <ConfirmOperationsModal
          isOpen={isConfirming}
          title={t('change_proposal_viewer.decision.approve_all_confirm.title')}
          description={t(
            'change_proposal_viewer.decision.approve_all_confirm.description',
          )}
          targets={confirmation.targets}
          confirmLabel={t('change_proposal_viewer.decision.approve_all')}
          confirmKind="primary"
          isSending={isBusy}
          onCancel={close}
          onConfirm={confirmWith(() => approve('all'))}
        />
      )}
      {confirmation?.action === 'discard' && (
        <ConfirmOperationsModal
          isOpen={isConfirming}
          title={t('change_proposal_viewer.decision.discard_confirm.title')}
          description={t(
            'change_proposal_viewer.decision.discard_confirm.description',
          )}
          targets={confirmation.targets}
          confirmLabel={t('change_proposal_viewer.decision.discard')}
          confirmKind="danger"
          isSending={isBusy}
          onCancel={close}
          onConfirm={confirmWith(discard)}
        />
      )}
    </div>
  );
};

export const DecisionPanel = ({
  proposal,
  role,
  decision,
}: DecisionPanelProps): JSX.Element | null => {
  const approvable = selectApprovableOperations(proposal.operations);
  const notifications = selectSwitchablePerPageNotifications(proposal, role);
  const { failure } = decision;

  if (approvable.length === 0 && notifications == null && failure == null) {
    return null;
  }

  return (
    <div className={styles.panel}>
      {failure != null && <DecisionFailureMessage failure={failure} />}
      {approvable.length > 0 && (
        <WholeDecisions
          approvable={approvable}
          role={role}
          decision={decision}
        />
      )}
      {notifications != null && (
        <PerPageNotificationsSwitch
          value={notifications.value}
          decision={decision}
        />
      )}
    </div>
  );
};
