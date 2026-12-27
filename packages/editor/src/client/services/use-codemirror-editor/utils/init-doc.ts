import { useCallback } from 'react';
import { Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

export type InitDoc = (doc?: string) => void;

export const useInitDoc = (view?: EditorView): InitDoc => {
  return useCallback(
    (doc) => {
      view?.dispatch({
        changes: {
          from: 0,
          to: view?.state.doc.length,
          insert: doc,
        },
        annotations: Transaction.addToHistory.of(false),
        // also while input from the user is refused
        filter: false,
      });
    },
    [view],
  );
};
