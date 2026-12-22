import { useCallback, useEffect } from 'react';
import type { PrimitiveAtom } from 'jotai';
import { atom, useAtomValue, useStore } from 'jotai';

type ProposalActionState<F> = {
  readonly isBusy: boolean;
  readonly failure: F | null;
};

type ProposalActionStatesAtom<F> = PrimitiveAtom<
  Readonly<Record<string, ProposalActionState<F>>>
>;

export const createProposalActionStatesAtom = <
  F,
>(): ProposalActionStatesAtom<F> => atom({});

export type ProposalAction<F> = ProposalActionState<F> & {
  // Does nothing while another task runs for the same proposal.
  readonly run: (
    task: (fail: (failure: F) => void) => Promise<void>,
  ) => Promise<void>;
  readonly clearFailure: () => void;
};

const IDLE = { isBusy: false, failure: null } as const;

// Kept per proposal outside the component: the viewer can leave the page and
// come back while an action is still running.
export const useProposalAction = <F>(
  statesAtom: ProposalActionStatesAtom<F>,
  proposalId: string,
): ProposalAction<F> => {
  const store = useStore();
  const state = useAtomValue(statesAtom)[proposalId] ?? IDLE;

  const update = useCallback(
    (patch: Partial<ProposalActionState<F>>): void => {
      store.set(statesAtom, (states) => ({
        ...states,
        [proposalId]: { ...IDLE, ...states[proposalId], ...patch },
      }));
    },
    [store, statesAtom, proposalId],
  );
  const clearFailure = useCallback(() => update({ failure: null }), [update]);

  // A failure that arrives after this stays until the viewer comes back.
  useEffect(() => clearFailure, [clearFailure]);

  const run: ProposalAction<F>['run'] = async (task) => {
    // A second click can arrive before the re-render that disables the button.
    if (store.get(statesAtom)[proposalId]?.isBusy) {
      return;
    }
    update({ isBusy: true, failure: null });
    try {
      await task((failure) => update({ failure }));
    } finally {
      update({ isBusy: false });
    }
  };

  return { ...state, run, clearFailure };
};
