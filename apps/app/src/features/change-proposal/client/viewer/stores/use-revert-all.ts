import { useCallback, useState } from 'react';

import loggerFactory from '~/utils/logger';

import type { RevertResult } from '../../../interfaces';
import {
  createProposalActionStatesAtom,
  useProposalAction,
} from './proposal-action-state';
import type { RevertActionResult } from './proposal-actions';
import { refreshAfterPageChange, revertOperations } from './proposal-actions';

const logger = loggerFactory(
  'growi:feature:change-proposal:viewer:use-revert-all',
);

export type RevertTarget = {
  readonly key: string;
  readonly path?: string;
};

// Kept as one value in state so `result` and `sentKeys` stay the same
// references for as long as this revert is shown (useRevertProgress needs that).
export type RevertRun = {
  readonly result: RevertResult;
  readonly targets: readonly RevertTarget[];
  readonly sentKeys: readonly string[];
};

export type RevertFailure = Exclude<RevertActionResult['type'], 'done'>;

export type RevertAll = {
  readonly isSending: boolean;
  readonly failure: RevertFailure | null;
  readonly lastRun: RevertRun | null;
  // A revert ended other than by a refusal, which changes nothing in core.
  // Unlike `failure`, never cleared.
  readonly mayHaveReverted: boolean;
  readonly revert: (targets: readonly RevertTarget[]) => Promise<void>;
  readonly clearFailure: () => void;
};

type RevertOutcome =
  | { readonly type: 'done'; readonly run: RevertRun }
  | { readonly type: 'failed'; readonly failure: RevertFailure };

const revertStatesAtom = createProposalActionStatesAtom<RevertOutcome>();

// `proposalId` must stay the same for the life of the component.
export const useRevertAll = (proposalId: string): RevertAll => {
  const [failure, setFailure] = useState<RevertFailure | null>(null);
  const [lastRun, setLastRun] = useState<RevertRun | null>(null);
  const [mayHaveReverted, setMayHaveReverted] = useState(false);
  const receive = useCallback((outcome: RevertOutcome): void => {
    if (outcome.type === 'done') {
      setLastRun(outcome.run);
      setMayHaveReverted(true);
    } else {
      setFailure(outcome.failure);
      if (outcome.failure === 'no-response') {
        setMayHaveReverted(true);
      }
    }
  }, []);
  const { isBusy, run } = useProposalAction(
    revertStatesAtom,
    proposalId,
    receive,
  );

  return {
    isSending: isBusy,
    failure,
    lastRun,
    mayHaveReverted,
    revert: (targets) =>
      run(async (deliver) => {
        const sentKeys = targets.map((target) => target.key);
        const actionResult = await revertOperations(proposalId, sentKeys);
        if (actionResult.type === 'done') {
          const { result } = actionResult;
          deliver({ type: 'done', run: { result, targets, sentKeys } });
          return;
        }
        deliver({ type: 'failed', failure: actionResult.type });
        if (actionResult.type === 'no-response') {
          // Only a refetch tells what core did.
          try {
            await refreshAfterPageChange(proposalId);
          } catch (err) {
            logger.warn(
              { err },
              'Failed to refresh after an unanswered revert',
            );
          }
        }
      }),
    clearFailure: () => setFailure(null),
  };
};
