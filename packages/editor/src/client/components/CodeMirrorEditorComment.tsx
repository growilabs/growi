import { type JSX, memo, useEffect } from 'react';
import type { Extension } from '@codemirror/state';
import { keymap } from '@codemirror/view';

import type { GlobalCodeMirrorEditorKey } from '../../consts/index.js';
import {
  CodeMirrorEditor,
  type CodeMirrorEditorProps,
} from '../components-internal/CodeMirrorEditor/index.js';
import { useCodeMirrorEditorIsolated } from '../stores/codemirror-editor.js';
import { useSelectionBubble } from '../stores/use-selection-bubble.js';

const additionalExtensions: Extension[] = [];

type Props = CodeMirrorEditorProps & {
  editorKey: string | GlobalCodeMirrorEditorKey;
  enableSelectionBubble?: boolean;
};

export const CodeMirrorEditorComment = memo((props: Props): JSX.Element => {
  const { editorKey, onSave, enableSelectionBubble = false, ...rest } = props;

  const { data: codeMirrorEditor } = useCodeMirrorEditorIsolated(editorKey);

  useSelectionBubble(codeMirrorEditor, enableSelectionBubble);

  // setup additional extensions
  useEffect(() => {
    return codeMirrorEditor?.appendExtensions?.(additionalExtensions);
  }, [codeMirrorEditor]);

  // set handler to comment with ctrl/cmd + Enter key
  useEffect(() => {
    if (onSave == null) {
      return;
    }

    const keymapExtension = keymap.of([
      {
        key: 'Mod-Enter',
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

    const cleanupFunction =
      codeMirrorEditor?.appendExtensions?.(keymapExtension);

    return cleanupFunction;
  }, [codeMirrorEditor, onSave]);

  return <CodeMirrorEditor editorKey={editorKey} onSave={onSave} {...rest} />;
});
