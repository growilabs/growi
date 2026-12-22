import { useCallback, useEffect } from 'react';
import type { PrimitiveAtom } from 'jotai';
import { atom, useAtomValue, useStore } from 'jotai';

type ProposalActionState<O> = {
  readonly isBusy: boolean;
  // Not handed to a component yet.
  readonly arrived: O | null;
};

type ProposalActionStatesAtom<O> = PrimitiveAtom<
  Readonly<Record<string, ProposalActionState<O>>>
>;

export const createProposalActionStatesAtom = <
  O,
>(): ProposalActionStatesAtom<O> => atom({});

type ProposalAction<O> = {
  readonly isBusy: boolean;
  // Does nothing while another task runs for the same proposal.
  readonly run: (
    task: (deliver: (outcome: O) => void) => Promise<void>,
  ) => Promise<void>;
};

const IDLE = { isBusy: false, arrived: null } as const;

/**
 * Runs one action at a time per proposal. Only what must outlive the component
 * is kept in the atom: the viewer can leave the page while an action runs, and
 * an outcome that arrives meanwhile waits there for the next component. Once
 * handed to `onArrive` (keep it stable) it is the component's own state, which
 * ends when the page is left.
 */
export const useProposalAction = <O>(
  statesAtom: ProposalActionStatesAtom<O>,
  proposalId: string,
  onArrive: (outcome: O) => void,
): ProposalAction<O> => {
  const store = useStore();
  const { isBusy, arrived } = useAtomValue(statesAtom)[proposalId] ?? IDLE;

  const update = useCallback(
    (patch: Partial<ProposalActionState<O>>): void => {
      store.set(statesAtom, (states) => ({
        ...states,
        [proposalId]: { ...IDLE, ...states[proposalId], ...patch },
      }));
    },
    [store, statesAtom, proposalId],
  );

  useEffect(() => {
    if (arrived != null) {
      onArrive(arrived);
      update({ arrived: null });
    }
  }, [arrived, onArrive, update]);

  const run: ProposalAction<O>['run'] = async (task) => {
    // A second click can arrive before the re-render that disables the button.
    if (store.get(statesAtom)[proposalId]?.isBusy) {
      return;
    }
    update({ isBusy: true });
    try {
      await task((outcome) => update({ arrived: outcome }));
    } finally {
      update({ isBusy: false });
    }
  };

  return { isBusy, run };
};
