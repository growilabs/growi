// @vitest-environment happy-dom

import type { EditorView } from '@growi/editor';
import { GlobalCodeMirrorEditorKey } from '@growi/editor';
import {
  type CodeMirrorEditorResult,
  useCodeMirrorEditorIsolated,
} from '@growi/editor/dist/client/stores/codemirror-editor';
import { renderHook } from '@testing-library/react';
import { mock } from 'vitest-mock-extended';

import { measureSnapshot } from './measure';
import type { LineMarker, ScrollSyncSnapshot } from './types';
import { useScrollSync } from './use-scroll-sync';

vi.mock('./measure', () => ({ measureSnapshot: vi.fn() }));
vi.mock('@growi/editor/dist/client/stores/codemirror-editor', () => ({
  useCodeMirrorEditorIsolated: vi.fn(),
}));

interface Pane {
  readonly el: HTMLDivElement;
  /** Values the hook wrote to scrollTop, in order. */
  readonly writes: number[];
  /** Moves the pane as the user or the browser would, without recording a write. */
  readonly scrollTo: (value: number) => void;
}

const createPane = (): Pane => {
  const el = document.createElement('div');
  const writes: number[] = [];
  let value = 0;
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => value,
    set: (next: number) => {
      value = next;
      writes.push(next);
    },
  });
  document.body.append(el);
  return {
    el,
    writes,
    scrollTo: (next) => {
      value = next;
    },
  };
};

// No markers and no scroll-past-end padding: the two panes map linearly, and
// in the middle range a preview scrollTop is 2.2 * (editor scrollTop) + 300.
const createSnapshot = (
  editorScrollTop: number,
  previewScrollTop: number,
  markers: readonly LineMarker[],
): ScrollSyncSnapshot => ({
  editor: {
    scrollTop: editorScrollTop,
    viewportHeight: 500,
    contentEnd: 2500,
    scrollHeight: 2500,
  },
  preview: {
    scrollTop: previewScrollTop,
    viewportHeight: 500,
    contentEnd: 5500,
    scrollHeight: 5500,
  },
  markers,
  editorLineCount: 100,
  editorTopOfLine: (line) => (line - 1) * 25,
});

let editorPane: Pane;
let editorContent: HTMLDivElement;
let previewPane: Pane;
let previewContent: HTMLDivElement;

const previewRefOf = (el: HTMLDivElement | null) => ({ current: el });

const renderScrollSync = (previewEl: HTMLDivElement | null = previewPane.el) =>
  renderHook(
    ({ previewRef }) =>
      useScrollSync(GlobalCodeMirrorEditorKey.MAIN, previewRef),
    { initialProps: { previewRef: previewRefOf(previewEl) } },
  );

const wheelOn = (target: Element) =>
  target.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));

const pressKeyOn = (target: Element) =>
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }),
  );

beforeEach(() => {
  document.body.replaceChildren();
  editorPane = createPane();
  editorContent = document.createElement('div');
  editorPane.el.append(editorContent);
  previewPane = createPane();
  previewContent = document.createElement('div');
  previewPane.el.append(previewContent);

  // DOM elements and EditorView do not fit mock()'s deep-partial overrides, so they are attached afterwards.
  const view = Object.assign(mock<EditorView>(), {
    scrollDOM: editorPane.el,
  } satisfies Partial<EditorView>);
  type CodeMirrorEditor = NonNullable<CodeMirrorEditorResult['data']>;
  vi.mocked(useCodeMirrorEditorIsolated).mockReturnValue({
    data: Object.assign(mock<CodeMirrorEditor>(), {
      view,
    } satisfies Partial<CodeMirrorEditor>),
  });

  vi.mocked(measureSnapshot).mockImplementation((editorView, root, markers) =>
    createSnapshot(editorView.scrollDOM.scrollTop, root.scrollTop, markers),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useScrollSync', () => {
  it('syncs the editor to the preview before any input', () => {
    const { result } = renderScrollSync();

    editorPane.scrollTo(1000);
    result.current.scrollEditorHandler();

    expect(previewPane.writes).toEqual([expect.closeTo(2500)]);
  });

  it.each<[string, () => Event]>([
    ['wheel', () => new WheelEvent('wheel', { bubbles: true })],
    ['touch', () => new Event('touchstart', { bubbles: true })],
    ['key', () => new KeyboardEvent('keydown', { bubbles: true })],
    [
      'primary button',
      () => new PointerEvent('pointerdown', { button: 0, bubbles: true }),
    ],
    [
      'middle button',
      () => new PointerEvent('pointerdown', { button: 1, bubbles: true }),
    ],
  ])('syncs the preview to the editor after a %s input on the preview', (_, createInput) => {
    const { result } = renderScrollSync();

    previewContent.dispatchEvent(createInput());
    previewPane.scrollTo(1620);
    result.current.scrollPreviewHandler();

    expect(editorPane.writes).toEqual([expect.closeTo(600)]);
  });

  it('does not move the editor when the preview scrolls while the editor was operated last', () => {
    const { result } = renderScrollSync();

    wheelOn(previewContent);
    wheelOn(editorContent);
    previewPane.scrollTo(2600);
    result.current.scrollPreviewHandler();

    expect(editorPane.writes).toEqual([]);
  });

  it('does not move the preview when the editor scrolls while the preview was operated last', () => {
    const { result } = renderScrollSync();

    wheelOn(previewContent);
    previewPane.scrollTo(2500);
    result.current.scrollPreviewHandler();
    // CodeMirror re-measures and adjusts its own scrollTop.
    editorPane.scrollTo(1012);
    result.current.scrollEditorHandler();

    expect(previewPane.writes).toEqual([]);
  });

  it('syncs an editor scroll started from outside both panes (e.g. a jump to a remote cursor)', () => {
    const { result } = renderScrollSync();
    const toolbarButton = document.createElement('button');
    document.body.append(toolbarButton);

    wheelOn(previewContent);
    toolbarButton.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true }),
    );
    editorPane.scrollTo(600);
    result.current.scrollEditorHandler();

    expect(previewPane.writes).toEqual([expect.closeTo(1620)]);
  });

  describe('when the pointer enters an element of the preview', () => {
    const enter = (tagName: string) => {
      const el = document.createElement(tagName);
      previewContent.append(el);
      wheelOn(editorContent);
      el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    };

    it('syncs the preview to the editor if it is an iframe, whose inputs never reach this window', () => {
      const { result } = renderScrollSync();

      enter('iframe');
      previewPane.scrollTo(1620);
      result.current.scrollPreviewHandler();

      expect(editorPane.writes).toEqual([expect.closeTo(600)]);
    });

    it('does not take it as an operation otherwise', () => {
      const { result } = renderScrollSync();

      enter('p');
      previewPane.scrollTo(1620);
      result.current.scrollPreviewHandler();

      expect(editorPane.writes).toEqual([]);
    });
  });

  describe('on a key whose target is document.body', () => {
    it('goes on with the preview when the preview was operated last', () => {
      const { result } = renderScrollSync();

      wheelOn(previewContent);
      pressKeyOn(document.body);
      previewPane.scrollTo(1620);
      result.current.scrollPreviewHandler();

      expect(editorPane.writes).toEqual([expect.closeTo(600)]);
    });

    it('goes on with the editor when the editor was operated last', () => {
      const { result } = renderScrollSync();

      wheelOn(editorContent);
      pressKeyOn(document.body);
      previewPane.scrollTo(1620);
      result.current.scrollPreviewHandler();

      expect(editorPane.writes).toEqual([]);
    });
  });

  it('skips a write that differs from the current value by less than 1px, and still syncs the next scroll', () => {
    const { result } = renderScrollSync();

    editorPane.scrollTo(1000);
    previewPane.scrollTo(2500.5);
    result.current.scrollEditorHandler();
    expect(previewPane.writes).toEqual([]);

    editorPane.scrollTo(600);
    result.current.scrollEditorHandler();
    expect(previewPane.writes).toEqual([expect.closeTo(1620)]);
  });

  it('treats an input on a preview element attached after the hook ran as a preview operation', () => {
    const previewRef = previewRefOf(null);
    const { result } = renderHook(() =>
      useScrollSync(GlobalCodeMirrorEditorKey.MAIN, previewRef),
    );

    previewRef.current = previewPane.el;
    wheelOn(previewContent);
    previewPane.scrollTo(2500);
    result.current.scrollPreviewHandler();

    expect(editorPane.writes).toEqual([expect.closeTo(1000)]);
  });

  describe('does nothing', () => {
    const scrollBothWays = (handlers: {
      scrollEditorHandler: () => void;
      scrollPreviewHandler: () => void;
    }) => {
      editorPane.scrollTo(1000);
      handlers.scrollEditorHandler();
      wheelOn(previewContent);
      previewPane.scrollTo(1620);
      handlers.scrollPreviewHandler();
    };

    it('without an editor instance', () => {
      vi.mocked(useCodeMirrorEditorIsolated).mockReturnValue({
        data: undefined,
      });
      const { result } = renderScrollSync();

      scrollBothWays(result.current);

      expect(editorPane.writes).toEqual([]);
      expect(previewPane.writes).toEqual([]);
    });

    it('without a preview element', () => {
      const { result } = renderScrollSync(null);

      scrollBothWays(result.current);

      expect(editorPane.writes).toEqual([]);
      expect(previewPane.writes).toEqual([]);
    });

    it('when no snapshot can be taken', () => {
      vi.mocked(measureSnapshot).mockReturnValue(null);
      const { result } = renderScrollSync();

      scrollBothWays(result.current);

      expect(editorPane.writes).toEqual([]);
      expect(previewPane.writes).toEqual([]);
    });
  });
});
