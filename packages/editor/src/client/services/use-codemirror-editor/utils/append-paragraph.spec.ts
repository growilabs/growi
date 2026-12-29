// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { describe, expect, it, onTestFinished } from 'vitest';
import { yCollab } from 'y-codemirror.next';
import * as Y from 'yjs';

import {
  openYText,
  shareYText,
} from '../../../services-internal/extensions/y-text-link.js';
import { appendParagraph } from './append-paragraph.js';

const LINK = '[a](/a)\n';

const setup = (body: string, anchor = 0, head = anchor) => {
  const yText = new Y.Doc().getText('codemirror');
  yText.insert(0, body);
  const undoManager = new Y.UndoManager(yText);
  const view = new EditorView();
  onTestFinished(() => view.destroy());
  openYText(view, yText);
  return {
    view,
    yText,
    undoManager,
    share: () => {
      shareYText(view, yCollab(yText, null, { undoManager }));
      view.dispatch({ selection: { anchor, head } });
    },
    type: (text: string) => view.dispatch(view.state.replaceSelection(text)),
    /** of the editor and of the shared text, which have to be the same */
    texts: () => [view.state.doc.toString(), yText.toString()],
  };
};
const createSharedView = (...args: Parameters<typeof setup>) => {
  const editor = setup(...args);
  editor.share();
  return editor;
};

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
    const { view, texts } = createSharedView(before);
    appendParagraph(view, LINK);
    expect(texts()).toEqual([after, after]);
  });

  it.each([
    ['at the beginning', 0, 0],
    ['in the middle', 3, 1],
    ['at the end', 5, 5],
  ])('leaves the caret and the selection as they are, %s', (_name, anchor, head) => {
    const { view } = createSharedView('# foo', anchor, head);
    appendParagraph(view, LINK);
    const { main } = view.state.selection;
    expect([main.anchor, main.head]).toEqual([anchor, head]);
  });

  it('goes after what someone else has just put at the end', () => {
    const { view, yText, texts } = createSharedView('body');
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(yText.doc as Y.Doc));
    other.getText('codemirror').insert('body'.length, ' of two\n');
    Y.applyUpdate(yText.doc as Y.Doc, Y.encodeStateAsUpdate(other));

    appendParagraph(view, LINK);
    const expected = `body of two\n\n${LINK}`;
    expect(texts()).toEqual([expected, expected]);
  });

  it('puts nothing into the shared text before the editor shares it', () => {
    const { view, texts } = setup('body');
    appendParagraph(view, LINK);
    expect(texts()).toEqual(['body', 'body']);
  });

  describe('undo and redo', () => {
    const withLink = (typed: string) => `${typed}body\n\n${LINK}`;

    it.each<
      [string, (editor: ReturnType<typeof setup>, append: () => void) => void]
    >([
      [
        'right before',
        ({ type }, append) => {
          type('ab');
          append();
        },
      ],
      [
        'some time before',
        ({ type, undoManager }, append) => {
          type('ab');
          undoManager.stopCapturing();
          append();
        },
      ],
      [
        'before and after',
        ({ type }, append) => {
          type('a');
          append();
          type('b');
        },
      ],
      [
        'after',
        ({ type }, append) => {
          append();
          type('ab');
        },
      ],
    ])('concern only what the user has typed %s it', (_name, edit) => {
      const editor = createSharedView('body');
      const { undoManager, texts } = editor;
      edit(editor, () => appendParagraph(editor.view, LINK));
      expect(texts()).toEqual([withLink('ab'), withLink('ab')]);

      undoManager.undo();
      expect(texts()).toEqual([withLink(''), withLink('')]);
      undoManager.undo();
      expect(texts()).toEqual([withLink(''), withLink('')]);

      undoManager.redo();
      expect(texts()).toEqual([withLink('ab'), withLink('ab')]);
    });

    it('still redoes what was undone before it', () => {
      const { view, type, undoManager, texts } = createSharedView('body');
      type('ab');
      undoManager.undo();
      appendParagraph(view, LINK);
      undoManager.redo();
      expect(texts()).toEqual([withLink('ab'), withLink('ab')]);
    });
  });
});
