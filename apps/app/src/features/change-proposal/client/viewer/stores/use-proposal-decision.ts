import { mutate } from 'swr';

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
import { getChangeProposalDetailKey } from './use-swrx-change-proposal';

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

const refreshDetail = async (proposalId: string): Promise<void> => {
  await mutate(getChangeProposalDetailKey(proposalId));
};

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

export const useProposalDecision = (proposalId: string): ProposalDecision => {
  const { isBusy, failure, run } = useProposalAction(
    decisionStatesAtom,
    proposalId,
  );

  // Refreshes whatever the result: a refusal means the view is out of date, and
  // without an answer only a refetch tells what core did.
  const send = (
    action: 'decision' | 'per-page-notifications',
    request: () => Promise<DecisionActionResult>,
    refresh: (id: string) => Promise<void> = refreshDetail,
  ): Promise<void> =>
    run(async (fail) => {
      const newFailure = toFailure(action, await request());
      if (newFailure != null) {
        fail(newFailure);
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
