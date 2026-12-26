import { atom, useAtomValue, useSetAtom } from 'jotai';

// Whether the editor's collaborative connection has completed its first sync.
// Until then the editor content is not the page body and must not be saved.
const hasSyncedYdocAtom = atom(false);

export const useHasSyncedYdoc = (): boolean => {
  return useAtomValue(hasSyncedYdocAtom);
};

export const useSetHasSyncedYdoc = () => {
  return useSetAtom(hasSyncedYdocAtom);
};
