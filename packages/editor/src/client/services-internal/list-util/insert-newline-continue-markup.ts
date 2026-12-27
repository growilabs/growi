import {
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  type SelectionRange,
} from '@codemirror/state';

// https://regex101.com/r/r9plEA/1
const indentAndMarkRE =
  /^(\s*)(>[> ]*|[*+-] \[[x ]\]\s|[*+-]\s|(\d+)([.)]\s))(\s*)/;
// https://regex101.com/r/HFYoFN/1
const indentAndMarkOnlyRE =
  /^(\s*)(>[> ]*|[*+-] \[[x ]\]|[*+-]|(\d+)[.)])(\s*)$/;

type NewlineReplacement = { readonly from: number; readonly insert: string };

const buildReplacement = (
  state: EditorState,
  range: SelectionRange,
): NewlineReplacement => {
  const { from, to } = range;
  const line = state.doc.lineAt(from);
  const strFromBol = state.sliceDoc(line.from, from);

  // The line holds nothing but markdown symbols: clear them
  const isMarkupOnlyLine =
    range.empty &&
    indentAndMarkOnlyRE.test(strFromBol) &&
    state.sliceDoc(to, line.to).trim() === '';
  if (isMarkupOnlyLine) {
    return { from: line.from, insert: state.lineBreak };
  }

  // The text before the cursor is markdown text: continue the markup
  const indentAndMark = strFromBol.match(indentAndMarkRE)?.[0];
  if (indentAndMark != null) {
    return { from, insert: state.lineBreak + indentAndMark };
  }

  return { from, insert: state.lineBreak };
};

export const insertNewlineContinueMarkupInRange = (
  state: EditorState,
  range: SelectionRange,
): { readonly changes: ChangeSpec; readonly range: SelectionRange } => {
  const { from, insert } = buildReplacement(state, range);
  return {
    changes: { from, to: range.to, insert },
    range: EditorSelection.cursor(from + insert.length),
  };
};
