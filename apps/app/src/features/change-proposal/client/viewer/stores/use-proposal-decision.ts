import { useState } from 'react';

import loggerFactory from '~/utils/logger';

import {
  createProposalActionStatesAtom,
  useProposalAction,
} from './proposal-action-state';
import type {
  DecisionActionResult,
  DecisionFailureReason,
} from './proposal-actions';
import {
  approveOperations,
  discardProposal,
  refreshAfterPageChange,
  setPerPageNotifications,
  skipOperations,
} from './proposal-actions';
import { refetchChangeProposal } from './use-swrx-change-proposal';

const logger = loggerFactory(
  'growi:feature:change-proposal:viewer:use-proposal-decision',
);

// 'no-response' carries no action: whether the action was done is unknown.
export type DecisionFailure =
  | {
      readonly type: 'refused';
      readonly action: 'decision' | 'per-page-notifications';
      readonly reason: DecisionFailureReason;
    }
  | { readonly type: 'no-response' };

export type ProposalDecision = {
  readonly isBusy: boolean;
  readonly failure: DecisionFailure | null;
  readonly approve: (target: readonly string[] | 'all') => Promise<void>;
  readonly skip: (operationKeys: readonly string[]) => Promise<void>;
  readonly discard: () => Promise<void>;
  readonly setPerPageNotifications: (enabled: boolean) => Promise<void>;
};

const decisionStatesAtom = createProposalActionStatesAtom<DecisionFailure>();

const toFailure = (
  action: 'decision' | 'per-page-notifications',
  result: DecisionActionResult,
): DecisionFailure | null => {
  switch (result.type) {
    case 'done':
      return null;
    case 'refused':
      return { type: 'refused', action, reason: result.reason };
    case 'no-response':
      return { type: 'no-response' };
  }
};

// `proposalId` must stay the same for the life of the component.
export const useProposalDecision = (proposalId: string): ProposalDecision => {
  const [failure, setFailure] = useState<DecisionFailure | null>(null);
  const { isBusy, run } = useProposalAction(
    decisionStatesAtom,
    proposalId,
    setFailure,
  );

  // Refreshes whatever the result: a refusal means the view is out of date, and
  // without an answer only a refetch tells what core did.
  const send = (
    action: 'decision' | 'per-page-notifications',
    request: () => Promise<DecisionActionResult>,
    refresh: (id: string) => Promise<void> = refetchChangeProposal,
  ): Promise<void> =>
    run(async (deliver) => {
      setFailure(null);
      const newFailure = toFailure(action, await request());
      if (newFailure != null) {
        deliver(newFailure);
      }
      try {
        await refresh(proposalId);
      } catch (err) {
        logger.warn({ err }, 'Failed to refresh after a decision');
      }
    });

  return {
    isBusy,
    failure,
    approve: (target) =>
      send(
        'decision',
        () => approveOperations(proposalId, target),
        refreshAfterPageChange,
      ),
    skip: (operationKeys) =>
      send('decision', () => skipOperations(proposalId, operationKeys)),
    discard: () => send('decision', () => discardProposal(proposalId)),
    setPerPageNotifications: (enabled) =>
      send('per-page-notifications', () =>
        setPerPageNotifications(proposalId, enabled),
      ),
  };
};
