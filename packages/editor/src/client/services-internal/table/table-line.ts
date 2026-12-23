import type { EditorState, Line, SelectionRange } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

// https://regex101.com/r/7BN2fR/10
const linePartOfTableRE = /^([^\r\n|]*)\|(([^\r\n|]*\|)+)$/;

export const isTableLine = (line: Line): boolean =>
  linePartOfTableRE.test(line.text);

export const getLinesInRange = (
  state: EditorState,
  range: SelectionRange,
): Line[] => {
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

export const isInTable = (editor: EditorView): boolean => {
  const { state } = editor;
  return isTableLine(state.doc.lineAt(state.selection.main.head));
};

export const isRangeInTable = (
  state: EditorState,
  range: SelectionRange,
): boolean => getLinesInRange(state, range).every(isTableLine);
