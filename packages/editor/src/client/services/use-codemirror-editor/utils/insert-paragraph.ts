import { useCallback } from 'react';
import type { EditorView } from '@codemirror/view';

export type InsertParagraph = (text: string) => void;

/**
 * Put a text above the line of the caret, as a paragraph of its own. Unlike
 * `insertText`, it leaves that line alone, and the caret stays in it.
 */
export const insertParagraph = (view: EditorView, text: string): void => {
  const { doc, selection } = view.state;
  const changes = view.state.changes({
    from: doc.lineAt(selection.main.head).from,
    // without the empty line, the line of the caret would continue the paragraph
    insert: `${text.trimEnd()}\n\n`,
  });
  view.dispatch({ changes, selection: selection.map(changes, 1) });
};

export const useInsertParagraph = (view?: EditorView): InsertParagraph => {
  return useCallback(
    (text) => {
      if (view != null) {
        insertParagraph(view, text);
      }
    },
    [view],
  );
};
