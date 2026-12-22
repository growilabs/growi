import { atom, useAtomValue, useSetAtom } from 'jotai';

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

const revertStatesAtom = createProposalActionStatesAtom<'failed'>();
const lastRunsAtom = atom<Readonly<Record<string, RevertRun>>>({});

export const useRevertAll = (proposalId: string): RevertAll => {
  const { isBusy, failure, run, clearFailure } = useProposalAction(
    revertStatesAtom,
    proposalId,
  );
  const lastRuns = useAtomValue(lastRunsAtom);
  const setLastRuns = useSetAtom(lastRunsAtom);

  return {
    isSending: isBusy,
    hasFailed: failure != null,
    lastRun: lastRuns[proposalId] ?? null,
    revert: (targets) =>
      run(async (fail) => {
        const sentKeys = targets.map((target) => target.key);
        const actionResult = await revertOperations(proposalId, sentKeys);
        if (actionResult.type !== 'done') {
          fail('failed');
          return;
        }
        const { result } = actionResult;
        setLastRuns((runs) => ({
          ...runs,
          [proposalId]: { result, targets, sentKeys },
        }));
      }),
    clearFailure,
  };
};
