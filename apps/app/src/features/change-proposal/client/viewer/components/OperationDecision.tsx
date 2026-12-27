import type { JSX } from 'react';
import { useTranslation } from 'next-i18next';

import type { OperationView } from '../../../interfaces';
import type { DecisionRole, OperationDecisionState } from '../domain';
import type { ProposalDecision } from '../stores/use-proposal-decision';
import { DecisionButton } from './DecisionButton';
import { SymbolIcon } from './SymbolIcon';

import styles from './OperationDecision.module.scss';

export type OperationDecisionProps = {
  readonly operation: OperationView;
  readonly state: OperationDecisionState;
  readonly role: DecisionRole;
  readonly approvesSamePage: boolean;
  // The element naming the page: the same buttons repeat for every operation.
  readonly titleId: string;
  readonly decision: Pick<ProposalDecision, 'isBusy' | 'approve' | 'skip'>;
};

const Notice = ({
  icon,
  text,
}: {
  readonly icon: string;
  readonly text: string;
}): JSX.Element => (
  <p className={styles.notice}>
    <SymbolIcon name={icon} className={styles['notice-icon']} />
    {text}
  </p>
);

export const OperationDecision = ({
  operation,
  state,
  role,
  approvesSamePage,
  titleId,
  decision,
}: OperationDecisionProps): JSX.Element => {
  const { t } = useTranslation();
  const { isBusy, approve, skip } = decision;

  if (state === 'awaiting-apply') {
    return (
      <Notice
        icon="hourglass_top"
        text={t('change_proposal_viewer.decision.awaiting_apply')}
      />
    );
  }

  return (
    <div className={styles.decision}>
      {operation.baseIsLatest === false && (
        <Notice
          icon="warning"
          text={t('change_proposal_viewer.decision.stale_notice')}
        />
      )}
      {approvesSamePage && (
        <Notice
          icon="info"
          text={t('change_proposal_viewer.decision.grouped_notice')}
        />
      )}
      <div className={styles.actions}>
        <DecisionButton
          className="btn-sm btn-primary"
          isBusy={isBusy}
          describedBy={titleId}
          onClick={() => approve([operation.key])}
        >
          {t('change_proposal_viewer.decision.approve')}
        </DecisionButton>
        {role === 'requester' && (
          <DecisionButton
            className="btn-sm btn-outline-neutral-secondary text-body"
            isBusy={isBusy}
            describedBy={titleId}
            onClick={() => skip([operation.key])}
          >
            {t('change_proposal_viewer.decision.skip')}
          </DecisionButton>
        )}
      </div>
    </div>
  );
};
