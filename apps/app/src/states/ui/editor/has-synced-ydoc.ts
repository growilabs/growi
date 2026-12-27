import { atom, useAtomValue, useSetAtom } from 'jotai';

import { useCurrentPageId } from '~/states/page';

// Whether the editor's collaborative connection has completed its first sync.
// Until then the editor content is not the page body and must not be saved.
const hasSyncedYdocAtom = atom(false);

// A page which does not exist has no connection to wait for.
export const useIsWaitingForFirstSync = (): boolean => {
  const pageId = useCurrentPageId();
  const hasSyncedYdoc = useAtomValue(hasSyncedYdocAtom);
  return pageId != null && !hasSyncedYdoc;
};

export const useSetHasSyncedYdoc = () => {
  return useSetAtom(hasSyncedYdocAtom);
};
