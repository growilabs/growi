import { atom, useAtomValue, useSetAtom } from 'jotai';

import { useCurrentPageId } from '~/states/page';

import { useEditorMode } from './editor-mode';
import { EditorMode } from './types';

// The page whose collaborative connection has completed its first sync in the
// editor. Until then the editor content is not the page body and must not be saved.
const syncedPageIdAtom = atom<string | undefined>(undefined);

// A page which does not exist has no connection to wait for.
export const useIsWaitingForFirstSync = (): boolean => {
  const pageId = useCurrentPageId();
  const syncedPageId = useAtomValue(syncedPageIdAtom);
  return pageId != null && syncedPageId !== pageId;
};

/**
 * Whether the user is in the editor and nothing can be put into it yet.
 * Always false in the view, where there is no sync to wait for.
 */
export const useIsEditorWaitingForFirstSync = (): boolean => {
  const { editorMode } = useEditorMode();
  const isWaitingForFirstSync = useIsWaitingForFirstSync();
  return editorMode === EditorMode.Editor && isWaitingForFirstSync;
};

export const useSetSyncedPageId = () => {
  return useSetAtom(syncedPageIdAtom);
};
