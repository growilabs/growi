// @vitest-environment jsdom
import { history, undo } from '@codemirror/commands';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { TFunction } from 'i18next';
import { afterEach, describe, expect, it } from 'vitest';

import { createBubbleDom } from './selection-bubble-dom.js';
import { BUBBLE_OPERATIONS } from './selection-bubble-operations.js';

// `TFunction` has no reasonable non-cast construction; the DOM builder only
// relies on its `(key) => string` shape.
const fakeT = ((key: string): string => `T:${key}`) as unknown as TFunction;

const views: EditorView[] = [];

// Destroying views cancels CodeMirror's pending measure frame, which would
// otherwise run after the test ends and call Range APIs jsdom lacks.
afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
  }
});

const createView = (doc: string, anchor: number, head: number): EditorView => {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.single(anchor, head),
      extensions: [history()],
    }),
  });
  views.push(view);
  return view;
};

const buttonsOf = (root: HTMLElement): HTMLButtonElement[] =>
  Array.from(root.querySelectorAll('button'));

describe('createBubbleDom', () => {
  it('renders one button per operation in order, labelled via t', () => {
    const view = createView('hello', 0, 5);
    const buttons = buttonsOf(createBubbleDom(view, fakeT, BUBBLE_OPERATIONS));

    expect(buttons.map((b) => b.title)).toEqual(
      BUBBLE_OPERATIONS.map((op) => `T:${op.labelKey}`),
    );
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(
      BUBBLE_OPERATIONS.map((op) => `T:${op.labelKey}`),
    );
    expect(buttons.map((b) => b.querySelector('span')?.textContent)).toEqual([
      'format_bold',
      'format_italic',
      'format_strikethrough',
      'code',
    ]);
    expect(buttons.every((b) => b.type === 'button')).toBe(true);
  });

  it('wraps the selection with ** and selects the whole changed text', () => {
    const view = createView('hello world', 0, 5);
    const [bold] = buttonsOf(createBubbleDom(view, fakeT, BUBBLE_OPERATIONS));

    bold.click();

    expect(view.state.doc.toString()).toBe('**hello** world');
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(9);
  });

  it('unwraps when the selection is already wrapped', () => {
    const view = createView('**hello** world', 0, 9);
    const [bold] = buttonsOf(createBubbleDom(view, fakeT, BUBBLE_OPERATIONS));

    bold.click();

    expect(view.state.doc.toString()).toBe('hello world');
  });

  it('restores the original document with a single undo', () => {
    const view = createView('hello world', 0, 5);
    const [bold] = buttonsOf(createBubbleDom(view, fakeT, BUBBLE_OPERATIONS));

    bold.click();
    undo(view);

    expect(view.state.doc.toString()).toBe('hello world');
  });

  it('prevents the default action of mousedown so focus and selection are kept', () => {
    const view = createView('hello', 0, 5);
    const [bold] = buttonsOf(createBubbleDom(view, fakeT, BUBBLE_OPERATIONS));

    const event = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
    });
    bold.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });
});
