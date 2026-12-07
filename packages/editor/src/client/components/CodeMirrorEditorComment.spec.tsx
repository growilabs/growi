// @vitest-environment jsdom
import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { cleanup, render } from '@testing-library/react';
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

import { useCodeMirrorEditorIsolated } from '../stores/codemirror-editor.js';
import { CodeMirrorEditorComment } from './CodeMirrorEditorComment.js';

// `TFunction` has no reasonable non-cast construction; the bubble only relies
// on its `(key) => string` shape.
const fakeT = ((key: string): string => `T:${key}`) as unknown as TFunction;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: fakeT }),
}));

const BOLD_LABEL = 'T:toolbar.bold';

// jsdom lacks Range layout APIs that CM's tooltip measure calls (see
// selection-bubble.spec.ts) and `CSS.escape`, which the toolbar's tooltips use.
const originalGetClientRects = Range.prototype.getClientRects;
beforeAll(() => {
  Range.prototype.getClientRects = (): DOMRectList =>
    document.createElement('div').getClientRects();
  vi.stubGlobal('CSS', {
    escape: (value: string): string =>
      value.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`),
  });
});
afterAll(() => {
  Range.prototype.getClientRects = originalGetClientRects;
  vi.unstubAllGlobals();
});

// Unmounting destroys the EditorView, so no measure frame runs after a test.
afterEach(() => {
  cleanup();
});

// The editor lives in a module-level jotai atomFamily keyed by editorKey, so
// each test uses its own key to avoid sharing an editor across tests.
let keySeq = 0;
const nextEditorKey = (): string => `comment-spec-${keySeq++}`;

type ProbeProps = {
  editorKey: string;
  onView: (view: EditorView) => void;
};

const EditorViewProbe = ({ editorKey, onView }: ProbeProps): null => {
  const { data } = useCodeMirrorEditorIsolated(editorKey);
  if (data?.view != null) {
    onView(data.view);
  }
  return null;
};

const renderWithSelection = async (
  enableSelectionBubble?: boolean,
): Promise<EditorView> => {
  const editorKey = nextEditorKey();
  let view: EditorView | undefined;

  render(
    <>
      <CodeMirrorEditorComment
        editorKey={editorKey}
        enableSelectionBubble={enableSelectionBubble}
      />
      <EditorViewProbe
        editorKey={editorKey}
        onView={(v) => {
          view = v;
        }}
      />
    </>,
  );

  const readyView = await vi.waitFor((): EditorView => {
    if (view == null) {
      throw new Error('editor view is not ready yet');
    }
    return view;
  });

  readyView.dispatch({ changes: { from: 0, insert: 'hello world' } });
  readyView.focus();
  readyView.dispatch({ selection: EditorSelection.single(0, 5) });

  return readyView;
};

const isBubbleShown = (view: EditorView): boolean =>
  view.dom.querySelector(`.cm-tooltip button[aria-label="${BOLD_LABEL}"]`) !=
  null;

describe('CodeMirrorEditorComment', () => {
  it('shows no bubble for a non-empty selection without enableSelectionBubble', async () => {
    const view = await renderWithSelection();

    // Let any (wrongly) registered bubble get a chance to measure and render.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(isBubbleShown(view)).toBe(false);
  });

  it('shows the bubble for a non-empty selection with enableSelectionBubble', async () => {
    const view = await renderWithSelection(true);

    await vi.waitFor(() => expect(isBubbleShown(view)).toBe(true));
  });
});
