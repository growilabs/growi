import type { EditorView } from '@codemirror/view';

import { insertNewlineContinueMarkupInRange } from '../list-util/index.js';
import {
  clearCellsInRange,
  insertNewRowToMarkdownTable,
  isInTable,
  isRangeInTable,
} from '../table/index.js';

export const insertNewlineOnEnter = (
  editor: EditorView,
  autoFormatMarkdownTable: boolean,
): void => {
  const { state } = editor;

  if (
    autoFormatMarkdownTable &&
    state.selection.main.empty &&
    isInTable(editor)
  ) {
    insertNewRowToMarkdownTable(editor);
    return;
  }

  const transaction = state.changeByRange((range) =>
    autoFormatMarkdownTable && isRangeInTable(state, range)
      ? clearCellsInRange(state, range)
      : insertNewlineContinueMarkupInRange(state, range),
  );

  editor.dispatch(transaction, { userEvent: 'input' });
};
