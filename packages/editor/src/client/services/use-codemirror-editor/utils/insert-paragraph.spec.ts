// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { insertParagraph } from './insert-paragraph.js';

/** The caret is written as `^` */
const run = (textWithCaret: string, inserted = '[a](/a)\n'): string => {
  const pos = textWithCaret.indexOf('^');
  const view = new EditorView({
    doc: textWithCaret.replace('^', ''),
    selection: { anchor: pos },
  });
  insertParagraph(view, inserted);
  const text = view.state.doc.toString();
  const { head } = view.state.selection.main;
  return `${text.slice(0, head)}^${text.slice(head)}`;
};

describe('insertParagraph', () => {
  it.each([
    ['at the beginning of the text', '^# h\n\nbody', '[a](/a)\n\n^# h\n\nbody'],
    ['at the end of a heading', 'x\n\n# h^\ny', 'x\n\n[a](/a)\n\n# h^\ny'],
    ['in an underlined heading', 'h^\n===\n', '[a](/a)\n\nh^\n===\n'],
    [
      'in the middle of the last line',
      'x\n\nfoo^bar',
      'x\n\n[a](/a)\n\nfoo^bar',
    ],
    ['in an empty text', '^', '[a](/a)\n\n^'],
  ])('leaves the line of the caret and the caret as they are, %s', (_name, before, after) => {
    expect(run(before)).toBe(after);
  });

  it('keeps several lines together', () => {
    expect(run('# h^', '[a](/a)\n[b](/b)\n')).toBe('[a](/a)\n[b](/b)\n\n# h^');
  });
});
