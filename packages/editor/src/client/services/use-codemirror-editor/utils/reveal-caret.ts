import { useCallback } from 'react';
import { EditorView } from '@codemirror/view';

/**
 * Scrolls the caret into view while the editor has focus; does nothing otherwise
 */
export type RevealCaret = () => void;

export const useRevealCaret = (view?: EditorView): RevealCaret => {
  return useCallback(() => {
    if (view == null || !view.hasFocus) {
      return;
    }
    view.dispatch({
      effects: EditorView.scrollIntoView(view.state.selection.main.head),
    });
  }, [view]);
};
