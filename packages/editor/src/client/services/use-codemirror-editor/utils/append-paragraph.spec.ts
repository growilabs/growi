// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { appendParagraph } from './append-paragraph.js';

const createView = (doc: string, anchor = 0, head = anchor) =>
  new EditorView({ doc, selection: { anchor, head } });

describe('appendParagraph', () => {
  it.each([
    ['an empty text', '', '[a](/a)\n'],
    ['a text without a line break at the end', 'x', 'x\n\n[a](/a)\n'],
    ['a text with a line break at the end', 'x\n', 'x\n\n[a](/a)\n'],
    ['a text with an empty line at the end', 'x\n\n', 'x\n\n[a](/a)\n'],
    ['a table', '| a |\n| - |\n| 1 |', '| a |\n| - |\n| 1 |\n\n[a](/a)\n'],
    ['a code block', '```\nx\n```\n', '```\nx\n```\n\n[a](/a)\n'],
    ['settings', '---\na: 1\n---\n', '---\na: 1\n---\n\n[a](/a)\n'],
  ])('separates the text from what is before it by one empty line, after %s', (_name, before, after) => {
    const view = createView(before);
    appendParagraph(view, '[a](/a)\n');
    expect(view.state.doc.toString()).toBe(after);
  });

  it.each([
    ['at the beginning', 0, 0],
    ['in the middle', 3, 1],
    ['at the end', 5, 5],
  ])('leaves the caret and the selection as they are, %s', (_name, anchor, head) => {
    const view = createView('# foo', anchor, head);
    appendParagraph(view, '[a](/a)\n');
    const { main } = view.state.selection;
    expect([main.anchor, main.head]).toEqual([anchor, head]);
  });
});
