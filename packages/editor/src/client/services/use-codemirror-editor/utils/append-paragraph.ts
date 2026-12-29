import { useCallback } from 'react';
import type { EditorView } from '@codemirror/view';

export type AppendParagraph = (text: string) => void;

/**
 * Put a text at the end of the document as a paragraph of its own. Unlike
 * `insertText`, it does not depend on the caret, and does not move it.
 */
export const appendParagraph = (view: EditorView, text: string): void => {
  const { doc } = view.state;
  const end = doc.sliceString(Math.max(0, doc.length - 2));
  let separator = '\n\n';
  if (end === '' || end === '\n\n') {
    separator = '';
  } else if (end.endsWith('\n')) {
    separator = '\n';
  }
  view.dispatch({ changes: { from: doc.length, insert: separator + text } });
};

export const useAppendParagraph = (view?: EditorView): AppendParagraph => {
  return useCallback(
    (text) => {
      if (view != null) {
        appendParagraph(view, text);
      }
    },
    [view],
  );
};
