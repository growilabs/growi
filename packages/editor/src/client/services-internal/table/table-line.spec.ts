import { EditorSelection, EditorState } from '@codemirror/state';

import { isRangeInTable } from './table-line.js';

const TABLE = ['| a | bc |', '| --- | --- |', '| d | ef |'].join('\n');

const createState = (doc: string, anchor: number, head: number): EditorState =>
  EditorState.create({ doc, selection: EditorSelection.single(anchor, head) });

describe('isRangeInTable', () => {
  const inTable = (doc: string, anchor: number, head: number): boolean => {
    const state = createState(doc, anchor, head);
    return isRangeInTable(state, state.selection.main);
  };

  it('is true when every selected line is a table row', () => {
    expect(inTable(TABLE, 6, 32)).toBe(true);
  });

  it('is false when the selection reaches outside the table', () => {
    expect(inTable(`text\n${TABLE}`, 2, 10)).toBe(false);
  });

  it('ignores the line a whole-row selection ends at the start of', () => {
    // the last row plus its line break, as a triple-click selects it
    expect(inTable(`${TABLE}\ntext`, 25, 36)).toBe(true);
  });
});
