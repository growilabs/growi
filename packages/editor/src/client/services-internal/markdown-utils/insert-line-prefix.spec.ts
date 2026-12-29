// @vitest-environment jsdom
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { insertLinePrefix } from './insert-line-prefix.js';

const createView = (doc: string, anchor: number, head?: number): EditorView => {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.create([
      EditorSelection.range(anchor, head ?? anchor),
    ]),
  });
  return new EditorView({ state });
};

describe('insertLinePrefix', () => {
  it('should add prefix to a single line', () => {
    const view = createView('hello', 0, 5);
    insertLinePrefix(view, '>');
    expect(view.state.doc.toString()).toBe('> hello');
  });

  it('should add prefix to an empty line', () => {
    const view = createView('', 0);
    insertLinePrefix(view, '>');
    expect(view.state.doc.toString()).toBe('> ');
  });

  it('should add prefix to multiple lines', () => {
    const doc = 'line one\nline two\nline three';
    const view = createView(doc, 0, doc.length);
    insertLinePrefix(view, '>');
    expect(view.state.doc.toString()).toBe(
      '> line one\n> line two\n> line three',
    );
  });

  it('should remove prefix when all non-empty lines already have it', () => {
    const doc = '> line one\n> line two';
    const view = createView(doc, 0, doc.length);
    insertLinePrefix(view, '>');
    expect(view.state.doc.toString()).toBe('line one\nline two');
  });

  it('should skip empty lines when adding prefix', () => {
    const doc = 'line one\n\nline three';
    const view = createView(doc, 0, doc.length);
    insertLinePrefix(view, '>');
    expect(view.state.doc.toString()).toBe('> line one\n\n> line three');
  });

  it.each([
    ['a list', '-', 'intro\n- foo'],
    ['a numbered list', '1.', 'intro\n1. foo'],
    ['a quote', '>', 'intro\n> foo'],
  ])('should remove the mark of %s with the caret at the end of the text, and put it back', (_name, prefix, doc) => {
    const view = createView(doc, doc.length);

    insertLinePrefix(view, prefix);
    expect(view.state.doc.toString()).toBe('intro\nfoo');
    expect(view.state.selection.main.head).toBe('intro\nfoo'.length);

    insertLinePrefix(view, prefix);
    expect(view.state.doc.toString()).toBe(doc);
    expect(view.state.selection.main.head).toBe(doc.length);
  });

  it('should move the caret at the beginning of a line behind the prefix', () => {
    const view = createView('foo', 0);
    insertLinePrefix(view, '-');
    expect(view.state.doc.toString()).toBe('- foo');
    expect(view.state.selection.main.head).toBe(2);
  });

  it('should keep the same words selected when removing and adding prefix', () => {
    const doc = '- one\n- two\n- three';
    const view = createView(doc, 3, doc.indexOf('o\n- three'));
    const selectedText = () => {
      const { from, to } = view.state.selection.main;
      return view.state.sliceDoc(from, to);
    };

    insertLinePrefix(view, '-');
    expect(view.state.doc.toString()).toBe('one\ntwo\n- three');
    expect(selectedText()).toBe('ne\ntw');

    insertLinePrefix(view, '-');
    expect(view.state.doc.toString()).toBe(doc);
    expect(selectedText()).toBe('ne\n- tw');
  });

  it.each([
    { doc: '  - foo', selected: [1, 2], result: '  foo', typed: ' xfoo' },
    { doc: '    - foo', selected: [1, 4], result: '    foo', typed: ' xfoo' },
    {
      doc: '    foo',
      selected: [1, 2],
      result: '    - foo',
      typed: ' x  - foo',
    },
  ])('should let the user type over the part of the indent selected in "$doc"', ({
    doc,
    selected: [anchor, head],
    result,
    typed,
  }) => {
    const view = createView(doc, anchor, head);

    insertLinePrefix(view, '-');
    expect(view.state.doc.toString()).toBe(result);

    view.dispatch(view.state.replaceSelection('x'));
    expect(view.state.doc.toString()).toBe(typed);
  });

  it('should handle heading prefix (#)', () => {
    const view = createView('hello', 0, 5);
    insertLinePrefix(view, '#');
    expect(view.state.doc.toString()).toBe('# hello');
  });
});
