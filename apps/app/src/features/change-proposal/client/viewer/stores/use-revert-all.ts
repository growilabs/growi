import { useCallback, useState } from 'react';

import type { RevertResult } from '../../../interfaces';
import {
  createProposalActionStatesAtom,
  useProposalAction,
} from './proposal-action-state';
import { revertOperations } from './proposal-actions';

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

export type RevertAll = {
  readonly isSending: boolean;
  readonly hasFailed: boolean;
  readonly lastRun: RevertRun | null;
  readonly revert: (targets: readonly RevertTarget[]) => Promise<void>;
  readonly clearFailure: () => void;
};

type RevertOutcome =
  | { readonly type: 'done'; readonly run: RevertRun }
  | { readonly type: 'failed' };

const revertStatesAtom = createProposalActionStatesAtom<RevertOutcome>();

// `proposalId` must stay the same for the life of the component.
export const useRevertAll = (proposalId: string): RevertAll => {
  const [hasFailed, setHasFailed] = useState(false);
  const [lastRun, setLastRun] = useState<RevertRun | null>(null);
  const receive = useCallback((outcome: RevertOutcome): void => {
    if (outcome.type === 'done') {
      setLastRun(outcome.run);
    } else {
      setHasFailed(true);
    }
  }, []);
  const { isBusy, run } = useProposalAction(
    revertStatesAtom,
    proposalId,
    receive,
  );

  return {
    isSending: isBusy,
    hasFailed,
    lastRun,
    revert: (targets) =>
      run(async (deliver) => {
        const sentKeys = targets.map((target) => target.key);
        const actionResult = await revertOperations(proposalId, sentKeys);
        deliver(
          actionResult.type === 'done'
            ? {
                type: 'done',
                run: { result: actionResult.result, targets, sentKeys },
              }
            : { type: 'failed' },
        );
      }),
    clearFailure: () => setHasFailed(false),
  };
};
