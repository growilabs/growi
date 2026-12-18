import {
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  type Line,
  type SelectionRange,
} from '@codemirror/state';

import { getLinesInRange, isTableLine } from './table-line.js';

// e.g. `| --- | :-: |`
const alignmentRowRE = /^[\s|:-]*-[\s|:-]*$/;

// Only the line right below a table's first row can be the alignment row;
// a body row made of dashes is ordinary cell text
const isAlignmentRow = (state: EditorState, line: Line): boolean => {
  if (line.number < 2 || !alignmentRowRE.test(line.text)) {
    return false;
  }
  const header = state.doc.line(line.number - 1);
  const isHeaderFirstRow =
    header.number === 1 || !isTableLine(state.doc.line(header.number - 1));
  return isTableLine(header) && isHeaderFirstRow;
};

type CellEdit = {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
};

// A backslash and the character after it, e.g. `\|` (cell text) or `\\`
const escapePairRE = /\\./g;

// Keeps only the cell separators, so the row keeps its columns.
// An escape pair is cell text and is never split; pairs are counted from
// the line start so that `\\|` reads as `\\` followed by a separator.
const keepCellSeparators = (
  state: EditorState,
  line: Line,
  from: number,
  to: number,
): CellEdit => {
  if (from === to) {
    return { from, to, insert: '' };
  }
  let start = from;
  let end = to;
  for (const match of line.text.matchAll(escapePairRE)) {
    const pairFrom = line.from + match.index;
    const pairTo = pairFrom + match[0].length;
    if (pairFrom < start && start < pairTo) start = pairFrom;
    if (pairFrom < end && end < pairTo) end = pairTo;
  }
  const insert = state.sliceDoc(start, end).replace(/\\.|[^|]/g, '');
  return { from: start, to: end, insert };
};

// Nothing precedes the first edit, so its offset holds after the change.
// When the cleared text starts with a kept pipe, the cursor goes after it,
// into the cell.
const cursorInFirstCell = (state: EditorState, edit: CellEdit): number =>
  state.sliceDoc(edit.from, edit.to).startsWith('|')
    ? edit.from + 1
    : edit.from;

export const clearCellsInRange = (
  state: EditorState,
  range: SelectionRange,
): { readonly changes: ChangeSpec; readonly range: SelectionRange } => {
  const edits = getLinesInRange(state, range)
    .filter((line) => !isAlignmentRow(state, line))
    .map((line) =>
      keepCellSeparators(
        state,
        line,
        Math.max(range.from, line.from),
        Math.min(range.to, line.to),
      ),
    );
  // A selection starting at a row's end leaves that row an empty edit
  const first = edits.find((edit) => edit.to > edit.from) ?? edits[0];
  return {
    changes: edits,
    range: EditorSelection.cursor(
      first == null ? range.from : cursorInFirstCell(state, first),
    ),
  };
};
