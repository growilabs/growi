import { useEffect, useRef, useState } from 'react';
import { EditorView, keymap } from '@codemirror/view';
import { YJS_WEBSOCKET_BASE_PATH } from '@growi/core/dist/consts';
import type { IUserHasId } from '@growi/core/dist/interfaces';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';

import { userColor } from '../../consts/index.js';
import type { EditingClient } from '../../interfaces/index.js';
import type { UseCodeMirrorEditor } from '../services/index.js';
import { yRichCursors } from '../services-internal/extensions/y-rich-cursors/index.js';
import {
  closeYText,
  openYText,
  shareYText,
  showYText,
} from '../services-internal/extensions/y-text-link.js';
import { useSecondaryYdocs } from './use-secondary-ydocs.js';

type Awareness = WebsocketProvider['awareness'];

type AwarenessState = {
  editors?: EditingClient;
  cursor?: {
    anchor: Y.RelativePosition;
    head: Y.RelativePosition;
  };
};

type Configuration = {
  user?: IUserHasId;
  pageId?: string;
  reviewMode?: boolean;
  /**
   * Reports the page whose document the editor shares, that is, since its
   * connection has completed the first sync. It stays when that connection drops
   * later. Must be a stable function.
   */
  onSyncedPageChange?: (pageId: string | undefined) => void;
  onEditorsUpdated?: (clientList: EditingClient[]) => void;
  onScrollToRemoteCursorReady?: (
    scrollFn: ((clientId: number) => void) | null,
  ) => void;
};

/**
 * Pure function that creates a scroll-to-remote-cursor callback.
 * Extracted for unit testability.
 *
 * @param awareness - Yjs awareness instance for reading remote cursor positions
 * @param activeDoc - The active Y.Doc used to resolve relative positions
 * @param getView - Lazy accessor for the CodeMirror EditorView
 */
export const createScrollToRemoteCursorFn = (
  awareness: Pick<Awareness, 'getStates'>,
  activeDoc: Y.Doc,
  getView: () => EditorView | undefined,
): ((clientId: number) => void) => {
  return (clientId: number) => {
    const state = awareness.getStates().get(clientId) as
      | AwarenessState
      | undefined;
    const cursor = state?.cursor;
    if (cursor?.head == null) return;

    const pos = Y.createAbsolutePositionFromRelativePosition(
      cursor.head,
      activeDoc,
    );
    if (pos == null) return;

    const view = getView();
    if (view == null) return;

    const { scrollDOM } = view;
    const prevBehavior = scrollDOM.style.scrollBehavior;
    scrollDOM.style.scrollBehavior = 'smooth';

    // First scroll — uses estimated heights for distant lines, so may land
    // at an approximate position.
    view.dispatch({
      effects: EditorView.scrollIntoView(pos.index, { y: 'center' }),
    });

    // Second scroll — after the view stabilizes, measured heights are
    // available and the scroll lands at the correct position.
    setTimeout(() => {
      scrollDOM.style.scrollBehavior = prevBehavior;
      view.dispatch({
        effects: EditorView.scrollIntoView(pos.index, { y: 'center' }),
      });
    }, 500);
  };
};

export const useCollaborativeEditorMode = (
  isEnabled: boolean,
  codeMirrorEditor?: UseCodeMirrorEditor,
  configuration?: Configuration,
): { isWaitingForFirstSync: boolean } => {
  const {
    user,
    pageId,
    onEditorsUpdated,
    onSyncedPageChange,
    reviewMode,
    onScrollToRemoteCursorReady,
  } = configuration ?? {};

  // Stable mutable ref passed to yRichCursors so off-screen indicator clicks
  // can invoke the scroll function without recreating the extension.
  const scrollCallbackRef = useRef<((clientId: number) => void) | null>(null);

  const { primaryDoc, activeDoc } =
    useSecondaryYdocs(isEnabled, {
      pageId,
      useSecondary: reviewMode,
    }) ?? {};

  // Set once the connection has completed its first sync
  const [syncedProvider, setSyncedProvider] = useState<WebsocketProvider>();
  // It is still the one of the previous page right after moving to another
  const provider =
    syncedProvider?.doc === primaryDoc ? syncedProvider : undefined;

  // reset editors
  useEffect(() => {
    if (!isEnabled) return;
    onEditorsUpdated?.([]);
  }, [isEnabled, onEditorsUpdated]);

  // Setup provider
  useEffect(() => {
    if (!isEnabled || pageId == null || primaryDoc == null) {
      return;
    }

    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const serverUrl = `${wsProtocol}//${window.location.host}${YJS_WEBSOCKET_BASE_PATH}`;

    const _provider = new WebsocketProvider(serverUrl, pageId, primaryDoc, {
      connect: true,
      resyncInterval: 3000,
    });

    const userLocalState: EditingClient = {
      clientId: primaryDoc.clientID,
      name: user?.name ?? `Guest User ${Math.floor(Math.random() * 100)}`,
      userId: user?._id,
      username: user?.username,
      imageUrlCached: user?.imageUrlCached,
      color: userColor.color,
      colorLight: userColor.light,
    };

    const { awareness } = _provider;
    awareness.setLocalStateField('editors', userLocalState);

    const emitEditorList = () => {
      if (onEditorsUpdated == null) return;
      const clientList = Array.from(awareness.getStates().values())
        .map((value) => value.editors)
        .filter((v): v is EditingClient => v != null);
      onEditorsUpdated(clientList);
    };

    const providerSyncHandler = (isSync: boolean) => {
      if (!isSync) return;
      setSyncedProvider(_provider);
      emitEditorList();
    };

    _provider.on('sync', providerSyncHandler);

    const updateAwarenessHandler = (_update: {
      added: number[];
      updated: number[];
      removed: number[];
    }) => {
      emitEditorList();
    };

    awareness.on('update', updateAwarenessHandler);

    return () => {
      setSyncedProvider(undefined);
      _provider.awareness.setLocalState(null);
      _provider.awareness.off('update', updateAwarenessHandler);
      _provider.off('sync', providerSyncHandler);
      _provider.disconnect();
      _provider.destroy();
    };
  }, [isEnabled, primaryDoc, onEditorsUpdated, pageId, user]);

  const view = codeMirrorEditor?.view;

  // Open the document
  useEffect(() => {
    if (!isEnabled || view == null || activeDoc == null) {
      return;
    }
    openYText(view, activeDoc.getText('codemirror'));
    return () => closeYText(view);
  }, [isEnabled, view, activeDoc]);

  // Only show it until the first sync: it is what an earlier visit left, and an
  // edit based on it must not reach the document
  useEffect(() => {
    if (!isEnabled || view == null || activeDoc == null) {
      return;
    }
    const activeText = activeDoc.getText('codemirror');

    if (provider == null) {
      showYText(view, activeText);
      return;
    }

    shareYText(view, [
      keymap.of(yUndoManagerKeymap),
      yCollab(activeText, null, {
        undoManager: new Y.UndoManager(activeText),
      }),
      yRichCursors(provider.awareness, {
        onClickIndicator: scrollCallbackRef,
      }),
    ]);
    onSyncedPageChange?.(pageId);
    return () => onSyncedPageChange?.(undefined);
  }, [isEnabled, view, activeDoc, provider, pageId, onSyncedPageChange]);

  // Setup scroll-to-remote-cursor callback
  useEffect(() => {
    if (
      !isEnabled ||
      provider == null ||
      activeDoc == null ||
      codeMirrorEditor == null
    ) {
      onScrollToRemoteCursorReady?.(null);
      return;
    }

    const scrollFn = createScrollToRemoteCursorFn(
      provider.awareness,
      activeDoc,
      () => codeMirrorEditor.view,
    );

    scrollCallbackRef.current = scrollFn;
    onScrollToRemoteCursorReady?.(scrollFn);

    return () => {
      scrollCallbackRef.current = null;
      onScrollToRemoteCursorReady?.(null);
    };
  }, [
    isEnabled,
    provider,
    activeDoc,
    codeMirrorEditor,
    onScrollToRemoteCursorReady,
  ]);

  return {
    isWaitingForFirstSync: isEnabled && pageId != null && provider == null,
  };
};
