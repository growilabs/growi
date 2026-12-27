// @vitest-environment jsdom
import { completionStatus, currentCompletions } from '@codemirror/autocomplete';
import { defaultKeymap, history } from '@codemirror/commands';
import {
  EditorSelection,
  EditorState,
  type Extension,
  Prec,
  StateEffect,
  Transaction,
} from '@codemirror/state';
import {
  EditorView,
  type KeyBinding,
  keymap,
  runScopeHandlers,
} from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';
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
import {
  buildDefaultExtensionsArg,
  createSlashCommandExtension,
} from '../../stores/use-default-extensions.js';
import { getKeymap } from '../keymaps/index.js';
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

interface SelectionSpec {
  readonly anchor: number;
  readonly head: number;
}

const createView = (
  doc: string,
  { anchor, head }: SelectionSpec,
  extensions: Extension[],
  base: Extension[] = editorBaseExtensions,
): EditorView => {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: EditorSelection.single(anchor, head),
      extensions: [...base, ...extensions],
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
  selection: SelectionSpec,
  base?: Extension[],
): Promise<EditorView> => {
  const view = createView(doc, selection, [selectionBubble(fakeT)], base);
  view.focus();
  await vi.waitFor(() => expect(isBubbleShown(view)).toBe(true));
  return view;
};

describe('selectionBubble', () => {
  describe('Escape', () => {
    it('closes the shown bubble and keeps the selection', async () => {
      const view = await createFocusedViewWithBubble('hello world', {
        anchor: 0,
        head: 5,
      });

      expect(press(view, { key: 'Escape' })).toBe(true);

      expect(isBubbleShown(view)).toBe(false);
      expect(selectionRange(view)).toEqual({ from: 0, to: 5 });
    });

    it('falls through to the default simplifySelection while the bubble is hidden', async () => {
      const view = await createFocusedViewWithBubble('hello world', {
        anchor: 0,
        head: 5,
      });
      press(view, { key: 'Escape' });
      expect(isBubbleShown(view)).toBe(false);

      expect(press(view, { key: 'Escape' })).toBe(true);

      expect(selectionRange(view)).toEqual({ from: 5, to: 5 });
    });
  });

  it('closes the bubble when the editor loses focus', async () => {
    const view = await createFocusedViewWithBubble('hello world', {
      anchor: 0,
      head: 5,
    });

    view.contentDOM.blur();

    await vi.waitFor(() => expect(isBubbleShown(view)).toBe(false));
  });

  it('keeps the bubble shown after a format is applied from it', async () => {
    const view = await createFocusedViewWithBubble('hello world', {
      anchor: 0,
      head: 5,
    });

    findBoldButton(view)?.click();

    expect(view.state.doc.toString()).toBe('**hello** world');
    expect(selectionRange(view)).toEqual({ from: 0, to: 9 });
    expect(isBubbleShown(view)).toBe(true);
  });

  it('leaves the result of an existing shortcut (Mod-b) unchanged', async () => {
    const control = createView('hello world', { anchor: 0, head: 5 }, []);
    control.focus();
    const withBubble = await createFocusedViewWithBubble('hello world', {
      anchor: 0,
      head: 5,
    });

    expect(pressModB(control)).toBe(true);
    expect(pressModB(withBubble)).toBe(true);

    expect(control.state.doc.toString()).toBe('**hello** world');
    expect(withBubble.state.doc.toString()).toBe(control.state.doc.toString());
    expect(selectionRange(withBubble)).toEqual(selectionRange(control));
  });

  describe('focus changes followed by back-to-back dispatches', () => {
    const dispatchTwice = (view: EditorView): void => {
      view.dispatch({ effects: StateEffect.appendConfig.of([]) });
      view.dispatch({ effects: StateEffect.appendConfig.of([]) });
    };

    it('shows the bubble for a new selection after focus returns', async () => {
      const view = await createFocusedViewWithBubble('hello world', {
        anchor: 0,
        head: 5,
      });
      view.contentDOM.blur();
      await vi.waitFor(() => expect(isBubbleShown(view)).toBe(false));

      view.focus();
      dispatchTwice(view);
      view.dispatch({ selection: { anchor: 6, head: 11 } });

      await vi.waitFor(() => expect(isBubbleShown(view)).toBe(true));
    });

    it('closes the shown bubble after focus is lost', async () => {
      const view = await createFocusedViewWithBubble('hello world', {
        anchor: 0,
        head: 5,
      });

      view.contentDOM.blur();
      dispatchTwice(view);

      await vi.waitFor(() => expect(isBubbleShown(view)).toBe(false));
    });
  });

  it('shows the bubble when registered after the editor already has focus', async () => {
    let focusNotified = false;
    const view = createView('hello world', { anchor: 0, head: 5 }, [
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

  describe('coexistence with emoji / slash autocompletion', () => {
    const completionBase: Extension[] = buildDefaultExtensionsArg(
      createSlashCommandExtension(fakeT),
    );

    const type = (view: EditorView, text: string): void => {
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        userEvent: 'input.type',
      });
    };

    const completionLabels = (view: EditorView): string[] =>
      currentCompletions(view.state).map((c) => c.label);

    it('opens the emoji completion when ":" and letters are typed, without the bubble', async () => {
      const view = createView(
        '',
        { anchor: 0, head: 0 },
        [selectionBubble(fakeT)],
        completionBase,
      );
      view.focus();

      type(view, ':smi');

      await vi.waitFor(() =>
        expect(completionStatus(view.state)).toBe('active'),
      );
      expect(completionLabels(view).some((l) => l.startsWith(':'))).toBe(true);
      expect(isBubbleShown(view)).toBe(false);
    });

    it('opens the slash completion when "/" is typed, without the bubble', async () => {
      const view = createView(
        '',
        { anchor: 0, head: 0 },
        [selectionBubble(fakeT)],
        completionBase,
      );
      view.focus();

      type(view, '/');

      await vi.waitFor(() =>
        expect(completionStatus(view.state)).toBe('active'),
      );
      expect(
        completionLabels(view).some((l) => l.startsWith('T:slash_command.')),
      ).toBe(true);
      expect(isBubbleShown(view)).toBe(false);
    });

    it('opens the completion when a trigger is typed over a shown bubble, and shows the bubble again for a new selection', async () => {
      const view = await createFocusedViewWithBubble(
        'hello world',
        { anchor: 0, head: 5 },
        completionBase,
      );

      type(view, ':smi');

      await vi.waitFor(() =>
        expect(completionStatus(view.state)).toBe('active'),
      );
      expect(isBubbleShown(view)).toBe(false);

      view.dispatch({ selection: { anchor: 0, head: 4 } });

      await vi.waitFor(() => expect(isBubbleShown(view)).toBe(true));
    });
  });

  describe('remote edits (a transaction with changes only)', () => {
    const applyRemoteInsertAtStart = (view: EditorView): void => {
      view.dispatch({
        changes: { from: 0, insert: 'x' },
        annotations: Transaction.remote.of(true),
      });
    };

    it('keeps the shown bubble and reuses its DOM element', async () => {
      const view = await createFocusedViewWithBubble('hello world', {
        anchor: 0,
        head: 5,
      });
      const bubbleRoot = findBoldButton(view)?.closest('.cm-tooltip');
      expect(bubbleRoot).not.toBeNull();

      applyRemoteInsertAtStart(view);

      expect(selectionRange(view)).toEqual({ from: 1, to: 6 });
      expect(findBoldButton(view)?.closest('.cm-tooltip')).toBe(bubbleRoot);
    });

    it('keeps the bubble hidden after an Escape dismiss', async () => {
      const view = await createFocusedViewWithBubble('hello world', {
        anchor: 0,
        head: 5,
      });
      press(view, { key: 'Escape' });
      expect(isBubbleShown(view)).toBe(false);

      applyRemoteInsertAtStart(view);

      expect(selectionRange(view)).toEqual({ from: 1, to: 6 });
      expect(isBubbleShown(view)).toBe(false);
    });
  });

  describe('with the vim keymap', () => {
    // vim handles keys in its own keydown DOM handler, which
    // `runScopeHandlers` would bypass, so real events go to contentDOM.
    const keydown = (view: EditorView, key: string): void => {
      view.contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      );
    };

    const isVisualMode = (view: EditorView): boolean =>
      getCM(view)?.state.vim?.visualMode === true;

    it('lets Escape leave visual mode, which empties the selection and closes the bubble', async () => {
      const { extension, precedence } = await getKeymap('vim');
      const view = createView('hello world', { anchor: 0, head: 0 }, [
        precedence(extension),
        selectionBubble(fakeT),
      ]);
      view.focus();

      for (const key of ['v', 'l', 'l']) {
        keydown(view, key);
      }
      expect(isVisualMode(view)).toBe(true);
      expect(view.state.selection.main.empty).toBe(false);
      await vi.waitFor(() => expect(isBubbleShown(view)).toBe(true));

      keydown(view, 'Escape');

      expect(isVisualMode(view)).toBe(false);
      expect(view.state.selection.main.empty).toBe(true);
      await vi.waitFor(() => expect(isBubbleShown(view)).toBe(false));
    });
  });
});
