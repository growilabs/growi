import { useEffect, useRef, useState } from 'react';
import { mutate } from 'swr';

import loggerFactory from '~/utils/logger';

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

export type DecisionFailure = {
  readonly action: 'decision' | 'per-page-notifications';
  readonly reason: DecisionFailureReason | 'no-response';
};

export type ProposalDecision = {
  readonly isBusy: boolean;
  readonly failure: DecisionFailure | null;
  readonly approve: (target: readonly string[] | 'all') => Promise<void>;
  readonly skip: (operationKeys: readonly string[]) => Promise<void>;
  readonly discard: () => Promise<void>;
  readonly setPerPageNotifications: (enabled: boolean) => Promise<void>;
};

type ActionKind = 'approve' | 'skip' | 'discard' | 'per-page-notifications';

const refreshAfterAction = async (
  proposalId: string,
  kind: ActionKind,
  resultType: DecisionActionResult['type'],
): Promise<void> => {
  if (kind === 'approve' && resultType === 'done') {
    await refreshAfterPageChange(proposalId);
    return;
  }
  if (resultType !== 'no-response' || kind === 'per-page-notifications') {
    await mutate(getChangeProposalDetailKey(proposalId));
  }
};

const toFailure = (
  kind: ActionKind,
  result: DecisionActionResult,
): DecisionFailure | null =>
  result.type === 'done'
    ? null
    : {
        action:
          kind === 'per-page-notifications'
            ? 'per-page-notifications'
            : 'decision',
        reason: result.type === 'refused' ? result.reason : 'no-response',
      };

export const useProposalDecision = (proposalId: string): ProposalDecision => {
  // Per proposal: the detail page keeps this hook mounted while it moves to
  // another proposal, which an action still running on the first must not block.
  const [busyIds, setBusyIds] = useState<readonly string[]>([]);
  // A second click can arrive before the re-render that disables the buttons.
  const busyIdsRef = useRef<readonly string[]>([]);
  const [lastFailure, setLastFailure] = useState<{
    readonly proposalId: string;
    readonly failure: DecisionFailure;
  } | null>(null);

  const shownProposalIdRef = useRef(proposalId);
  useEffect(() => {
    shownProposalIdRef.current = proposalId;
    setLastFailure(null);
  }, [proposalId]);

  const run = async (
    kind: ActionKind,
    send: () => Promise<DecisionActionResult>,
  ): Promise<void> => {
    if (busyIdsRef.current.includes(proposalId)) {
      return;
    }
    const updateBusyIds = (ids: readonly string[]): void => {
      busyIdsRef.current = ids;
      setBusyIds(ids);
    };

    updateBusyIds([...busyIdsRef.current, proposalId]);
    setLastFailure(null);
    try {
      const result = await send();
      const failure = toFailure(kind, result);
      if (failure != null && shownProposalIdRef.current === proposalId) {
        setLastFailure({ proposalId, failure });
      }
      await refreshAfterAction(proposalId, kind, result.type);
    } catch (err) {
      logger.warn({ err }, 'Failed to refresh after a decision');
    } finally {
      updateBusyIds(busyIdsRef.current.filter((id) => id !== proposalId));
    }
  };

  return {
    isBusy: busyIds.includes(proposalId),
    failure:
      lastFailure?.proposalId === proposalId ? lastFailure.failure : null,
    approve: (target) =>
      run('approve', () => approveOperations(proposalId, target)),
    skip: (operationKeys) =>
      run('skip', () => skipOperations(proposalId, operationKeys)),
    discard: () => run('discard', () => discardProposal(proposalId)),
    setPerPageNotifications: (enabled) =>
      run('per-page-notifications', () =>
        setPerPageNotifications(proposalId, enabled),
      ),
  };
};
