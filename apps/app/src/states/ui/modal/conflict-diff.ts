import { atom, useAtomValue, useSetAtom } from 'jotai';

// Resolve conflict handler type
// revisionId is the version the modal has on screen: saving against it lets the
// server detect anything newer that the user has not seen.
type ResolveConflictHandler = (
  newMarkdown: string,
  revisionId: string,
) => Promise<void> | void;

// State type for conflict diff modal
type ConflictDiffModalState = {
  isOpened: boolean;
  requestRevisionBody?: string;
  onResolve?: ResolveConflictHandler;
};

// Atom definition
const conflictDiffModalAtom = atom<ConflictDiffModalState>({
  isOpened: false,
});

// Read-only hook
export const useConflictDiffModalStatus = () => {
  return useAtomValue(conflictDiffModalAtom);
};

// Actions-only hook
export const useConflictDiffModalActions = () => {
  const setState = useSetAtom(conflictDiffModalAtom);

  const open = (
    requestRevisionBody: string,
    onResolve: ResolveConflictHandler,
  ) => {
    setState({ isOpened: true, requestRevisionBody, onResolve });
  };

  const close = () => {
    setState({
      isOpened: false,
      requestRevisionBody: undefined,
      onResolve: undefined,
    });
  };

  return { open, close };
};
