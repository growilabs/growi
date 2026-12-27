import { type JSX, useEffect, useState } from 'react';
import { useTranslation } from 'next-i18next';

import { useIsGuestUser, useIsReadOnlyUser } from '~/states/context';

import type { ChangeProposalView, OperationView } from '../../../../interfaces';
import {
  deriveDecisionRole,
  deriveOperationDecision,
  hasSamePageApprovable,
  selectSwitchablePerPageNotifications,
} from '../../domain';
import { useProposalDecision } from '../../stores/use-proposal-decision';
import type { RevertFailure } from '../../stores/use-revert-all';
import { useRevertAll } from '../../stores/use-revert-all';
import { useSWRxChangeProposal } from '../../stores/use-swrx-change-proposal';
import { OperationItem, type OperationItemProps } from '../OperationItem';
import { RequesterOnlySection } from '../RequesterOnlySection';
import { StatePanel } from '../StatePanel';
import { useFocusFallback } from '../use-focus-fallback';
import { ChangeProposalNotFound } from './ChangeProposalNotFound';
import { DecisionFailureMessage } from './DecisionFailureMessage';
import { DecisionPanel } from './DecisionPanel';
import { ProposalSummaryHeader } from './ProposalSummaryHeader';
import { RemainingOperationsList } from './RemainingOperationsList';
import { RevertAllButton } from './RevertAllButton';
import { RevertRequestModal } from './RevertRequestModal';
import { RevertResultList } from './RevertResultList';

import styles from './ChangeProposalDetail.module.scss';

type ChangeProposalDetailProps = { readonly proposalId: string };

const useLastFoundProposal = (
  current: ChangeProposalView | null,
): ChangeProposalView | null => {
  const [lastFound, setLastFound] = useState<ChangeProposalView | null>(null);
  useEffect(() => {
    if (current != null) {
      setLastFound(current);
    }
  }, [current]);
  return lastFound;
};

const REVERT_FAILURE_LABEL_KEYS = {
  refused: 'change_proposal_viewer.revert_all.error',
  'no-response': 'change_proposal_viewer.revert_all.no_response',
} as const satisfies Record<RevertFailure, string>;

const SKELETON_OPERATION_KEYS = ['a', 'b'] as const;

const DetailSkeleton = (): JSX.Element => {
  const { t } = useTranslation();
  return (
    <div aria-busy="true">
      <span className="visually-hidden">{t('Loading')}</span>
      <div aria-hidden="true" className="placeholder-glow">
        <div className={styles.skeleton}>
          <span className="placeholder col-2 rounded-pill" />
          <span className="placeholder col-7" />
          <span className="placeholder col-5" />
        </div>
        {SKELETON_OPERATION_KEYS.map((key) => (
          <div key={key} className={styles.skeleton}>
            <span className="placeholder col-3" />
            <span className="placeholder col-8" />
          </div>
        ))}
      </div>
    </div>
  );
};

const Detail = ({
  proposalId,
}: ChangeProposalDetailProps): JSX.Element | null => {
  const { t } = useTranslation();
  const { data, error } = useSWRxChangeProposal(proposalId);
  const revertAll = useRevertAll(proposalId);
  const revertRun = revertAll.lastRun;
  const decision = useProposalDecision(proposalId);
  const isGuest = useIsGuestUser();
  const isReadOnly = useIsReadOnlyUser();
  const { fallbackRef, focusProps } = useFocusFallback<HTMLHeadingElement>();

  const found = data?.type === 'found' ? data.proposal : null;
  const lastFound = useLastFoundProposal(found);

  if (error != null && data == null) {
    return (
      <StatePanel icon="error" variant="error">
        {t('change_proposal_viewer.detail.error')}
      </StatePanel>
    );
  }
  if (data == null) {
    return <DetailSkeleton />;
  }

  // See design.md (ChangeProposalDetail) for why a not-found refetch is
  // ignored once a revert may have changed a page.
  const proposal = found ?? (revertAll.mayHaveReverted ? lastFound : null);
  if (proposal == null) {
    return <ChangeProposalNotFound />;
  }

  const { operations } = proposal;
  const role = deriveDecisionRole(proposal.viewerRole, { isGuest, isReadOnly });

  const toOperationDecision = (
    operation: OperationView,
  ): OperationItemProps['decision'] => {
    const state = deriveOperationDecision(operation);
    if (role == null || state == null) {
      return undefined;
    }
    return {
      state,
      role,
      approvesSamePage: hasSamePageApprovable(operation, operations),
      decision,
    };
  };

  return (
    <div className={styles.detail} {...focusProps}>
      <ProposalSummaryHeader
        proposal={proposal}
        showsPerPageNotifications={
          selectSwitchablePerPageNotifications(proposal, role) == null
        }
      />
      {/* Not in the panel, which goes away with the role: a refusal may be
          because the viewer has just been removed from the reviewers. */}
      {decision.failure != null && (
        <DecisionFailureMessage failure={decision.failure} />
      )}
      {role != null && (
        <DecisionPanel proposal={proposal} role={role} decision={decision} />
      )}
      <div className={styles.actions}>
        <RevertAllButton proposal={proposal} revertAll={revertAll} />
        {/* Not in the button, which goes away with the last revertible operation. */}
        {revertAll.failure != null && (
          <StatePanel icon="error" variant="error">
            {t(REVERT_FAILURE_LABEL_KEYS[revertAll.failure])}
          </StatePanel>
        )}
        <RevertRequestModal proposal={proposal} />
      </div>
      {revertRun != null && (
        <RevertResultList
          proposalId={proposalId}
          run={revertRun}
          originalOperations={operations}
        />
      )}
      <RequesterOnlySection view={proposal} />
      <RemainingOperationsList view={proposal} />
      <section className={styles.operations}>
        <h2 ref={fallbackRef} tabIndex={-1} className={styles['section-title']}>
          {t('change_proposal_viewer.detail.operations')}
        </h2>
        <ul className={styles['operation-list']}>
          {operations.map((operation) => (
            <li key={operation.key}>
              <OperationItem
                proposal={proposal}
                operation={operation}
                decision={toOperationDecision(operation)}
              />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
};

// Keyed, so that nothing below carries over to another proposal: an open
// confirmation would otherwise list one proposal's paths and send to another.
export const ChangeProposalDetail = ({
  proposalId,
}: ChangeProposalDetailProps): JSX.Element => (
  <Detail key={proposalId} proposalId={proposalId} />
);
