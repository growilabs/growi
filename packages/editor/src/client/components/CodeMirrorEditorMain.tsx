import { type JSX, useEffect, useMemo } from 'react';
import type { Extension } from '@codemirror/state';
import { keymap, scrollPastEnd } from '@codemirror/view';
import type { IUserHasId } from '@growi/core/dist/interfaces';
import type { ReactCodeMirrorProps } from '@uiw/react-codemirror';
import deepmerge from 'ts-deepmerge';

import { GlobalCodeMirrorEditorKey } from '../../consts/index.js';
import type { EditingClient } from '../../interfaces/index.js';
import {
  CodeMirrorEditor,
  type CodeMirrorEditorProps,
} from '../components-internal/CodeMirrorEditor/index.js';
import {
  codemirrorEditorClassForUnifiedMergeView,
  setDataLine,
  useUnifiedMergeView,
} from '../services-internal/index.js';
import { useCodeMirrorEditorIsolated } from '../stores/codemirror-editor.js';
import { useCollaborativeEditorMode } from '../stores/use-collaborative-editor-mode.js';
import { useSelectionBubble } from '../stores/use-selection-bubble.js';

const additionalExtensions: Extension[] = [[scrollPastEnd(), setDataLine]];

type Props = Omit<CodeMirrorEditorProps, 'isInputLocked'> & {
  user?: IUserHasId;
  pageId?: string;
  initialValue?: string;
  enableCollaboration?: boolean;
  enableUnifiedMergeView?: boolean;
  onEditorsUpdated?: (clientList: EditingClient[]) => void;
  onSyncedPageChange?: (pageId: string | undefined) => void;
  onScrollToRemoteCursorReady?: (
    scrollFn: ((clientId: number) => void) | null,
  ) => void;
};

export const CodeMirrorEditorMain = (props: Props): JSX.Element => {
  const {
    user,
    pageId,
    enableCollaboration = false,
    enableUnifiedMergeView = false,
    cmProps,
    onSave,
    onEditorsUpdated,
    onSyncedPageChange,
    onScrollToRemoteCursorReady,
    ...otherProps
  } = props;

  const { data: codeMirrorEditor } = useCodeMirrorEditorIsolated(
    GlobalCodeMirrorEditorKey.MAIN,
  );

  // Lock from here rather than by a prop: the lock has to go in the same render
  // which binds the editor to the document, or it would drop remote changes
  const { isWaitingForFirstSync } = useCollaborativeEditorMode(
    enableCollaboration,
    codeMirrorEditor,
    {
      user,
      pageId,
      onEditorsUpdated,
      onSyncedPageChange,
      onScrollToRemoteCursorReady,
      reviewMode: enableUnifiedMergeView,
    },
  );

  useUnifiedMergeView(enableUnifiedMergeView, codeMirrorEditor, { pageId });

  useSelectionBubble(codeMirrorEditor, true);

  // setup additional extensions
  useEffect(() => {
    return codeMirrorEditor?.appendExtensions?.(additionalExtensions);
  }, [codeMirrorEditor]);

  // set handler to save with shortcut key
  useEffect(() => {
    if (onSave == null) {
      return;
    }

    const extension = keymap.of([
      {
        key: 'Mod-s',
        preventDefault: true,
        run: () => {
          const doc = codeMirrorEditor?.getDoc();
          if (doc != null) {
            onSave();
          }
          return true;
        },
      },
    ]);

    const cleanupFunction = codeMirrorEditor?.appendExtensions?.(extension);

    return cleanupFunction;
  }, [codeMirrorEditor, onSave]);

  const cmPropsOverride = useMemo<ReactCodeMirrorProps>(
    () =>
      deepmerge(cmProps ?? {}, {
        // Disable the basic history configuration since this component uses Y.UndoManager instead
        basicSetup: {
          history: false,
        },
      }),
    [cmProps],
  );

  return (
    <CodeMirrorEditor
      editorKey={GlobalCodeMirrorEditorKey.MAIN}
      className={codemirrorEditorClassForUnifiedMergeView}
      onSave={onSave}
      cmProps={cmPropsOverride}
      isInputLocked={isWaitingForFirstSync}
      {...otherProps}
    />
  );
};
