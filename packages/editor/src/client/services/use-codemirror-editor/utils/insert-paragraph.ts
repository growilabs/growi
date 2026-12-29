import { useCallback } from 'react';
import type { EditorView } from '@codemirror/view';

export type InsertParagraph = (text: string) => void;

/**
 * Put a text above the line of the caret, as a paragraph of its own. Unlike
 * `insertText`, it leaves that line alone, and the caret stays in it.
 */
export const insertParagraph = (view: EditorView, text: string): void => {
  const { doc, selection } = view.state;
  const line = doc.lineAt(selection.main.head);
  const isBelowText =
    line.number > 1 && doc.line(line.number - 1).text.trim() !== '';
  const changes = view.state.changes({
    from: line.from,
    // Without the empty lines, the text would become part of what is above, such
    // as a row of a table, or the line of the caret would become part of the text
    insert: `${isBelowText ? '\n' : ''}${text.trimEnd()}\n\n`,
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
