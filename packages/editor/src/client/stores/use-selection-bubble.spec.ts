// @vitest-environment jsdom
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { renderHook } from '@testing-library/react';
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
import { mock } from 'vitest-mock-extended';

import type { UseCodeMirrorEditor } from '../services/index.js';
import { useAppendExtensions } from '../services/use-codemirror-editor/utils/append-extensions.js';
import { useSelectionBubble } from './use-selection-bubble.js';

// `TFunction` has no reasonable non-cast construction; the bubble only relies
// on its `(key) => string` shape.
const fakeT = ((key: string): string => `T:${key}`) as unknown as TFunction;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: fakeT }),
}));

const BOLD_LABEL = 'T:toolbar.bold';

const views: EditorView[] = [];

// jsdom lacks Range layout APIs that CM's tooltip measure calls; see
// selection-bubble.spec.ts.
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

const createFocusedViewWithSelection = (): EditorView => {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: 'hello world',
      selection: EditorSelection.single(0, 5),
    }),
  });
  views.push(view);
  view.focus();
  return view;
};

const isBubbleShown = (view: EditorView): boolean =>
  view.dom.querySelector(`.cm-tooltip button[aria-label="${BOLD_LABEL}"]`) !=
  null;

// Uses the real `appendExtensions` bound to the real view.
const renderSelectionBubbleHook = (view: EditorView, initialEnabled: boolean) =>
  renderHook(
    ({ enabled }: { enabled: boolean }) => {
      const appendExtensions = useAppendExtensions(view);
      useSelectionBubble(
        mock<UseCodeMirrorEditor>({ appendExtensions }),
        enabled,
      );
    },
    { initialProps: { enabled: initialEnabled } },
  );

describe('useSelectionBubble', () => {
  it('shows no bubble for a non-empty selection when disabled', async () => {
    const view = createFocusedViewWithSelection();

    renderSelectionBubbleHook(view, false);

    // Let any (wrongly) registered bubble get a chance to measure and render.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(isBubbleShown(view)).toBe(false);
  });

  it('shows the bubble for a non-empty selection when enabled', async () => {
    const view = createFocusedViewWithSelection();

    renderSelectionBubbleHook(view, true);

    await vi.waitFor(() => expect(isBubbleShown(view)).toBe(true));
  });

  it('removes the bubble when switched from enabled to disabled', async () => {
    const view = createFocusedViewWithSelection();
    const { rerender } = renderSelectionBubbleHook(view, true);
    await vi.waitFor(() => expect(isBubbleShown(view)).toBe(true));

    rerender({ enabled: false });

    await vi.waitFor(() => expect(isBubbleShown(view)).toBe(false));
  });

  it('removes the bubble on unmount', async () => {
    const view = createFocusedViewWithSelection();
    const { unmount } = renderSelectionBubbleHook(view, true);
    await vi.waitFor(() => expect(isBubbleShown(view)).toBe(true));

    unmount();

    await vi.waitFor(() => expect(isBubbleShown(view)).toBe(false));
  });

  it('does nothing when the editor is not ready', () => {
    expect(() =>
      renderHook(() => useSelectionBubble(undefined, true)),
    ).not.toThrow();
  });
});
