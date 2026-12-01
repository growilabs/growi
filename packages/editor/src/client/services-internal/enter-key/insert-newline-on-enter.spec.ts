import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

import { insertNewlineOnEnter } from './insert-newline-on-enter.js';

const TABLE = ['| a | bc |', '| --- | --- |', '| d | ef |'].join('\n');

const views: EditorView[] = [];

afterEach(() => {
  views.splice(0).forEach((view) => {
    view.destroy();
  });
});

const pressEnter = (
  doc: string,
  ranges: readonly [anchor: number, head: number][],
  autoFormatMarkdownTable: boolean,
  mainIndex = 0,
): { lines: string[]; cursors: number[] } => {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.create(
        ranges.map(([anchor, head]) => EditorSelection.range(anchor, head)),
        mainIndex,
      ),
      extensions: [EditorState.allowMultipleSelections.of(true)],
    }),
  });
  views.push(view);

  insertNewlineOnEnter(view, autoFormatMarkdownTable);

  return {
    lines: view.state.doc.toString().split('\n'),
    cursors: view.state.selection.ranges.map((r) => {
      expect(r.empty).toBe(true);
      return r.head;
    }),
  };
};

describe('insertNewlineOnEnter', () => {
  it('adds a table row when the cursor is at the end of a row', () => {
    const result = pressEnter(TABLE, [[TABLE.length, TABLE.length]], true);

    expect(result.lines).toHaveLength(4);
    expect(result.lines[3]).toMatch(/^\|\s+\|\s+\|$/);
  });

  it('clears the selected text in a table without adding a row', () => {
    // select "b" in the header
    const result = pressEnter(TABLE, [[6, 7]], true);

    expect(result.lines).toEqual(['| a | c |', '| --- | --- |', '| d | ef |']);
    expect(result.cursors).toEqual([6]);
  });

  it('clears every selected range in a table and keeps each cursor', () => {
    // select "a" in the header and "d" in the last row
    const result = pressEnter(
      TABLE,
      [
        [2, 3],
        [27, 28],
      ],
      true,
    );

    expect(result.lines).toEqual(['|  | bc |', '| --- | --- |', '|  | ef |']);
    expect(result.cursors).toEqual([2, 26]);
  });

  it('handles a table range by its cells even when the main range is outside the table', () => {
    // main: "e" in the paragraph, secondary: "a" in the header
    const result = pressEnter(
      `text\n${TABLE}`,
      [
        [1, 2],
        [7, 8],
      ],
      true,
    );

    expect(result.lines).toEqual([
      't',
      'xt',
      '|  | bc |',
      '| --- | --- |',
      '| d | ef |',
    ]);
    expect(result.cursors).toEqual([2, 7]);
  });

  it('replaces a selection in a table with a line break when table formatting is off', () => {
    const result = pressEnter(TABLE, [[6, 7]], false);

    expect(result.lines).toEqual([
      '| a | ',
      'c |',
      '| --- | --- |',
      '| d | ef |',
    ]);
  });

  it('continues list markup outside a table', () => {
    const result = pressEnter('- foo', [[5, 5]], true);

    expect(result.lines).toEqual(['- foo', '- ']);
  });
});
