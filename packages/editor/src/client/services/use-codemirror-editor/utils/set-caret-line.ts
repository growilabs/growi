import { useCallback } from 'react';
import { EditorView } from '@codemirror/view';

export type SetCaretLine = (lineNumber?: number) => void;

const setCaretLine = (view?: EditorView, lineNumber?: number): void => {
  const doc = view?.state.doc;

  if (doc == null) {
    return;
  }

  try {
    const posOfLineEnd = doc.line(lineNumber ?? 1).to;
    view?.dispatch({
      selection: {
        anchor: posOfLineEnd,
        head: posOfLineEnd,
      },
      scrollIntoView: true,
      effects: EditorView.scrollIntoView(posOfLineEnd, {
        x: 'end',
        y: 'center',
      }),
    });
    // focus
    view?.focus();
  } catch (_: unknown) {
    // if posOfLineEnd is not found.
  }
};

export const useSetCaretLine = (view?: EditorView): SetCaretLine => {
  return useCallback(
    (lineNumber?: number) => setCaretLine(view, lineNumber),
    [view],
  );
};
