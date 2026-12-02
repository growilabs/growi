import {
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  type Line,
  type SelectionRange,
} from '@codemirror/state';

import { linePartOfTableRE } from './insert-new-row-to-table-markdown.js';

// e.g. `| --- | :-: |`
const alignmentRowRE = /^[\s|:-]*-[\s|:-]*$/;

const isTableLine = (line: Line): boolean => linePartOfTableRE.test(line.text);

const getLinesInRange = (state: EditorState, range: SelectionRange): Line[] => {
  const first = state.doc.lineAt(range.from).number;
  const endLine = state.doc.lineAt(range.to);
  // A selection that ends at the very start of a line (e.g. a triple-click)
  // does not select anything on that line
  const last =
    !range.empty && range.to === endLine.from
      ? endLine.number - 1
      : endLine.number;
  return Array.from({ length: last - first + 1 }, (_, i) =>
    state.doc.line(first + i),
  );
};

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

// Keeps only the cell separators, so the row keeps its columns.
// An escaped pipe `\|` is cell text and is never split.
const keepCellSeparators = (
  state: EditorState,
  line: Line,
  from: number,
  to: number,
): CellEdit => {
  const start =
    from > line.from && state.sliceDoc(from - 1, from + 1) === '\\|'
      ? from - 1
      : from;
  const end =
    to < line.to && state.sliceDoc(to - 1, to + 1) === '\\|' ? to + 1 : to;
  const insert = state.sliceDoc(start, end).replace(/\\\||[^|]/g, '');
  return { from: start, to: end, insert };
};

// Nothing precedes the first edit, so its offset holds after the change.
// A cleared row keeps its leading pipe; the cursor goes after it, into the cell.
const cursorInFirstCell = (state: EditorState, edit: CellEdit): number =>
  edit.insert.startsWith('|') && state.doc.lineAt(edit.from).from === edit.from
    ? edit.from + 1
    : edit.from;

export const isRangeInTable = (
  state: EditorState,
  range: SelectionRange,
): boolean => getLinesInRange(state, range).every(isTableLine);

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
  const [first] = edits;
  return {
    changes: edits,
    range: EditorSelection.cursor(
      first == null ? range.from : cursorInFirstCell(state, first),
    ),
  };
};
