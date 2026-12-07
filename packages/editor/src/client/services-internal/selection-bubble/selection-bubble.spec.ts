// @vitest-environment jsdom
import { defaultKeymap, history } from '@codemirror/commands';
import {
  EditorSelection,
  EditorState,
  type Extension,
  Prec,
  StateEffect,
} from '@codemirror/state';
import {
  EditorView,
  type KeyBinding,
  keymap,
  runScopeHandlers,
} from '@codemirror/view';
import type { TFunction } from 'i18next';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { generateAddMarkdownSymbolCommand } from '../../services/use-codemirror-editor/utils/editor-shortcuts/generate-add-markdown-symbol-command.js';
import { toggleMarkdownSymbol } from '../markdown-utils/index.js';
import { selectionBubble } from './selection-bubble.js';

// `TFunction` has no reasonable non-cast construction; the bubble only relies
// on its `(key) => string` shape.
const fakeT = ((key: string): string => `T:${key}`) as unknown as TFunction;

const BOLD_LABEL = 'T:toolbar.bold';

// Mirrors the bold shortcut registered by `useEditorShortcuts`
// (default-precedence keymap, 'mod-b' outside vim).
const boldKeyBinding: KeyBinding = {
  key: 'mod-b',
  run: (view) =>
    generateAddMarkdownSymbolCommand(
      (prefix: string, suffix: string) =>
        toggleMarkdownSymbol(view, prefix, suffix),
      '**',
      '**',
    )(view),
};

// Mirrors how the real editor registers CodeMirror's default keymap
// (see stores/use-default-extensions.ts).
const editorBaseExtensions: Extension[] = [
  history(),
  keymap.of([boldKeyBinding]),
  Prec.lowest(keymap.of(defaultKeymap)),
];

const views: EditorView[] = [];

// jsdom (used because happy-dom fires `selectionchange` synchronously, which
// re-enters EditorView.update) lacks Range layout APIs that CM's tooltip
// measure calls; empty rects make the anchor resolve to "out of view".
const originalGetClientRects = Range.prototype.getClientRects;
beforeAll(() => {
  Range.prototype.getClientRects = (): DOMRectList =>
    document.createElement('div').getClientRects();
});
afterAll(() => {
  Range.prototype.getClientRects = originalGetClientRects;
});

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.remove();
  }
});

const createView = (
  doc: string,
  anchor: number,
  head: number,
  extensions: Extension[],
): EditorView => {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: EditorSelection.single(anchor, head),
      extensions: [...editorBaseExtensions, ...extensions],
    }),
  });
  views.push(view);
  return view;
};

const findBoldButton = (view: EditorView): HTMLButtonElement | null =>
  view.dom.querySelector<HTMLButtonElement>(
    `.cm-tooltip button[aria-label="${BOLD_LABEL}"]`,
  );

const isBubbleShown = (view: EditorView): boolean =>
  findBoldButton(view) != null;

const press = (view: EditorView, init: KeyboardEventInit): boolean =>
  runScopeHandlers(view, new KeyboardEvent('keydown', init), 'editor');

const pressModB = (view: EditorView): boolean =>
  press(view, { key: 'b', ctrlKey: true });

const selectionRange = (view: EditorView): { from: number; to: number } => {
  const { from, to } = view.state.selection.main;
  return { from, to };
};

const createFocusedViewWithBubble = async (
  doc: string,
  anchor: number,
  head: number,
): Promise<EditorView> => {
  const view = createView(doc, anchor, head, [selectionBubble(fakeT)]);
  view.focus();
  await vi.waitFor(() => expect(isBubbleShown(view)).toBe(true));
  return view;
};

describe('selectionBubble', () => {
  describe('Escape', () => {
    it('closes the shown bubble and keeps the selection', async () => {
      const view = await createFocusedViewWithBubble('hello world', 0, 5);

      expect(press(view, { key: 'Escape' })).toBe(true);

      expect(isBubbleShown(view)).toBe(false);
      expect(selectionRange(view)).toEqual({ from: 0, to: 5 });
    });

    it('falls through to the default simplifySelection while the bubble is hidden', async () => {
      const view = await createFocusedViewWithBubble('hello world', 0, 5);
      press(view, { key: 'Escape' });
      expect(isBubbleShown(view)).toBe(false);

      expect(press(view, { key: 'Escape' })).toBe(true);

      expect(selectionRange(view)).toEqual({ from: 5, to: 5 });
    });
  });

  it('closes the bubble when the editor loses focus', async () => {
    const view = await createFocusedViewWithBubble('hello world', 0, 5);

    view.contentDOM.blur();

    await vi.waitFor(() => expect(isBubbleShown(view)).toBe(false));
  });

  it('keeps the bubble shown after a format is applied from it', async () => {
    const view = await createFocusedViewWithBubble('hello world', 0, 5);

    findBoldButton(view)?.click();

    expect(view.state.doc.toString()).toBe('**hello** world');
    expect(selectionRange(view)).toEqual({ from: 0, to: 9 });
    expect(isBubbleShown(view)).toBe(true);
  });

  it('leaves the result of an existing shortcut (Mod-b) unchanged', async () => {
    const control = createView('hello world', 0, 5, []);
    control.focus();
    const withBubble = await createFocusedViewWithBubble('hello world', 0, 5);

    expect(pressModB(control)).toBe(true);
    expect(pressModB(withBubble)).toBe(true);

    expect(control.state.doc.toString()).toBe('**hello** world');
    expect(withBubble.state.doc.toString()).toBe(control.state.doc.toString());
    expect(selectionRange(withBubble)).toEqual(selectionRange(control));
  });

  it('shows the bubble when registered after the editor already has focus', async () => {
    let focusNotified = false;
    const view = createView('hello world', 0, 5, [
      EditorView.updateListener.of((update) => {
        if (update.focusChanged && update.view.hasFocus) {
          focusNotified = true;
        }
      }),
    ]);
    view.focus();
    // Wait until CM has delivered its (deferred) focus notification, so the
    // bubble cannot learn about the focus from it.
    await vi.waitFor(() => expect(focusNotified).toBe(true));

    view.dispatch({
      effects: StateEffect.appendConfig.of(selectionBubble(fakeT)),
    });

    await vi.waitFor(() => expect(isBubbleShown(view)).toBe(true));
  });
});
