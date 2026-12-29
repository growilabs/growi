import { useCallback } from 'react';
import type { EditorView } from '@codemirror/view';
import { ySyncFacet } from 'y-codemirror.next';
import type * as Y from 'yjs';

export type AppendParagraph = (text: string) => void;

// `null` and the origin of the editor are what the undo manager keeps track of
const ORIGIN = 'append-paragraph';

/**
 * Put a text at the end of the shared text as a paragraph of its own. Unlike
 * `insertText`, it does not depend on the caret, does not move it, and is not
 * undone together with what the user types: the end may be out of sight.
 */
export const appendParagraph = (view: EditorView, text: string): void => {
  const sync: { ytext: Y.Text } | undefined = view.state.facet(ySyncFacet);
  // Not shared, which is also when the editor refuses input
  if (sync == null) {
    return;
  }

  const { ytext } = sync;
  const end = ytext.toString().slice(-2);
  let separator = '\n\n';
  if (end === '' || end === '\n\n') {
    separator = '';
  } else if (end.endsWith('\n')) {
    separator = '\n';
  }
  ytext.doc?.transact(() => {
    ytext.insert(ytext.length, separator + text);
  }, ORIGIN);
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
