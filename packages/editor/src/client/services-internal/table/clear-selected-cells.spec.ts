import { EditorSelection, EditorState } from '@codemirror/state';

import { clearCellsInRange, isRangeInTable } from './clear-selected-cells.js';

const TABLE = ['| a | bc |', '| --- | --- |', '| d | ef |'].join('\n');

const createState = (doc: string, anchor: number, head: number): EditorState =>
  EditorState.create({ doc, selection: EditorSelection.single(anchor, head) });

const clear = (
  doc: string,
  anchor: number,
  head: number,
): { lines: string[]; cursor: number } => {
  const state = createState(doc, anchor, head);
  const next = state.update(
    state.changeByRange((range) => clearCellsInRange(state, range)),
  ).state;
  expect(next.selection.main.empty).toBe(true);
  return {
    lines: next.doc.toString().split('\n'),
    cursor: next.selection.main.head,
  };
};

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

describe('clearCellsInRange', () => {
  it('erases the selected text and leaves a cursor where it began', () => {
    // select "e" in the last row
    const result = clear(TABLE, 31, 32);

    expect(result.lines).toEqual(['| a | bc |', '| --- | --- |', '| d | f |']);
    expect(result.cursor).toBe(31);
  });

  it('keeps the pipes when the selection spans cells and rows', () => {
    // from "c" in the header to "e" in the last row
    const result = clear(TABLE, 7, 32);

    expect(result.lines).toEqual(['| a | b|', '| --- | --- |', '||f |']);
    expect(result.cursor).toBe(7);
  });

  it('keeps the alignment row when the selection is inside it', () => {
    const result = clear(TABLE, 13, 16);

    expect(result.lines).toEqual(TABLE.split('\n'));
    expect(result.cursor).toBe(13);
  });

  it('leaves the cursor in the first cleared cell when the selection starts in the alignment row', () => {
    // from the middle of the alignment row to "e" in the last row
    const result = clear(TABLE, 16, 32);

    expect(result.lines).toEqual(['| a | bc |', '| --- | --- |', '||f |']);
    expect(result.cursor).toBe(26);
  });

  it('clears a body row made of dashes like any other text', () => {
    const doc = ['| a | b |', '| --- | --- |', '| - | -- |'].join('\n');

    // select "--" in the last row
    const result = clear(doc, 30, 32);

    expect(result.lines[2]).toBe('| - |  |');
    expect(result.cursor).toBe(30);
  });

  it('erases an escaped pipe together with its backslash', () => {
    // select "a \| b"
    const result = clear('| a \\| b | c |', 2, 8);

    expect(result.lines).toEqual(['|  | c |']);
    expect(result.cursor).toBe(2);
  });

  it('never splits an escaped pipe at the edge of the selection', () => {
    // select "| b", starting between the backslash and its pipe
    const result = clear('| a \\| b | c |', 5, 8);

    expect(result.lines).toEqual(['| a  | c |']);
    expect(result.cursor).toBe(4);
  });

  it('clears only the cells of a row selected with its line break', () => {
    const result = clear(`${TABLE}\ntext`, 25, 36);

    expect(result.lines).toEqual([
      '| a | bc |',
      '| --- | --- |',
      '|||',
      'text',
    ]);
    // inside the first cell, not before the row's leading pipe
    expect(result.cursor).toBe(26);
  });
});
