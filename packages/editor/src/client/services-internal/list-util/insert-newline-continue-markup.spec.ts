import { EditorSelection, EditorState } from '@codemirror/state';

import { insertNewlineContinueMarkupInRange } from './insert-newline-continue-markup.js';

const pressEnter = (
  doc: string,
  ranges: readonly { anchor: number; head?: number }[],
): { doc: string; cursors: number[] } => {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.create(
      ranges.map(({ anchor, head }) =>
        EditorSelection.range(anchor, head ?? anchor),
      ),
    ),
    extensions: [EditorState.allowMultipleSelections.of(true)],
  });
  const next = state.update(
    state.changeByRange((range) =>
      insertNewlineContinueMarkupInRange(state, range),
    ),
  ).state;
  return {
    doc: next.doc.toString(),
    cursors: next.selection.ranges.map((r) => {
      expect(r.empty).toBe(true);
      return r.head;
    }),
  };
};

describe('insertNewlineContinueMarkupInRange', () => {
  describe('with a collapsed cursor', () => {
    it('inserts a line break in plain text', () => {
      const result = pressEnter('hello world', [{ anchor: 5 }]);

      expect(result.doc).toBe('hello\n world');
      expect(result.cursors).toEqual([6]);
    });

    it('continues the list markup', () => {
      const result = pressEnter('- foo', [{ anchor: 5 }]);

      expect(result.doc).toBe('- foo\n- ');
      expect(result.cursors).toEqual([8]);
    });

    it('clears a markup-only line', () => {
      const result = pressEnter('- foo\n- ', [{ anchor: 8 }]);

      expect(result.doc).toBe('- foo\n\n');
      expect(result.cursors).toEqual([7]);
    });

    it('moves the text after the markup to a new item', () => {
      const result = pressEnter('- foo', [{ anchor: 2 }]);

      expect(result.doc).toBe('- \n- foo');
      expect(result.cursors).toEqual([5]);
    });
  });

  describe('with a non-empty selection', () => {
    it('replaces the selected plain text with a line break', () => {
      const result = pressEnter('hello world', [{ anchor: 2, head: 9 }]);

      expect(result.doc).toBe('he\nld');
      expect(result.cursors).toEqual([3]);
    });

    it('replaces a backward selection the same way', () => {
      const result = pressEnter('hello world', [{ anchor: 9, head: 2 }]);

      expect(result.doc).toBe('he\nld');
      expect(result.cursors).toEqual([3]);
    });

    it('replaces a selection spanning lines', () => {
      const result = pressEnter('abc\ndef', [{ anchor: 1, head: 6 }]);

      expect(result.doc).toBe('a\nf');
      expect(result.cursors).toEqual([2]);
    });

    it('replaces the selection inside a list item and continues the markup', () => {
      const result = pressEnter('- foo bar', [{ anchor: 6, head: 9 }]);

      expect(result.doc).toBe('- foo \n- ');
      expect(result.cursors).toEqual([9]);
    });

    it('keeps the list markup when the whole item text is selected', () => {
      const result = pressEnter('- foo bar', [{ anchor: 2, head: 9 }]);

      expect(result.doc).toBe('- \n- ');
      expect(result.cursors).toEqual([5]);
    });

    it('replaces every selected range', () => {
      const result = pressEnter('aaa bbb', [
        { anchor: 0, head: 1 },
        { anchor: 4, head: 5 },
      ]);

      expect(result.doc).toBe('\naa \nbb');
      expect(result.cursors).toEqual([1, 5]);
    });
  });
});
