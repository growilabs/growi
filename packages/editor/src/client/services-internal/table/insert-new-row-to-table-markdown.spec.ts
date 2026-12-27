// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { insertNewRowToMarkdownTable } from './insert-new-row-to-table-markdown.js';

/** The caret is written as `^` */
const run = (textWithCaret: string): string => {
  const pos = textWithCaret.indexOf('^');
  const editor = new EditorView({
    doc: textWithCaret.replace('^', ''),
    selection: { anchor: pos },
  });
  insertNewRowToMarkdownTable(editor);
  const text = editor.state.doc.toString();
  const { head } = editor.state.selection.main;
  return `${text.slice(0, head)}^${text.slice(head)}`;
};

const HEAD = '| a | b |\n| - | - |\n';

describe('insertNewRowToMarkdownTable', () => {
  it('adds a row below, and goes to its first cell', () => {
    expect(run(`${HEAD}| 1 | 2 |^\n| 3 | 4 |\n\nend`)).toBe(
      `${HEAD}| 1 | 2 |\n| ^  |   |\n| 3 | 4 |\n\nend`,
    );
  });

  it('formats the table and goes to the next row, from inside a row', () => {
    expect(run(`${HEAD}| 1^ |  2 |\n| 3 | 4 |\n\nend`)).toBe(
      `${HEAD}| 1 | 2 |\n| ^3 | 4 |\n\nend`,
    );
  });

  it('formats the table and goes to the end of the row, from inside the last one', () => {
    expect(run(`${HEAD}| 1^ |  2 |\n\nend`)).toBe(`${HEAD}| 1 | 2 |^\n\nend`);
  });

  it('removes the last row when it is empty, and leaves the table', () => {
    expect(run(`${HEAD}| 1 | 2 |\n| ^  |   |\n\nend`)).toBe(
      `${HEAD}| 1 | 2 |\n\n^\nend`,
    );
  });

  it('removes the last row even at the end of the text', () => {
    expect(run(`${HEAD}| 1 | 2 |\n| ^  |   |`)).toBe(`${HEAD}| 1 | 2 |\n^`);
  });
});
