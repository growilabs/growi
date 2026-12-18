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
import {
  createPreviewMarkerCache,
  type PreviewMarkerCache,
} from './preview-marker-cache';
import type { LineMarker, ScrollSyncSnapshot } from './types';
import { useScrollSync } from './use-scroll-sync';

vi.mock('./measure', () => ({ measureSnapshot: vi.fn() }));
vi.mock('./preview-marker-cache', () => ({
  createPreviewMarkerCache: vi.fn(),
}));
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

const MARKERS: readonly LineMarker[] = [];

let now = 0;
let editorPane: Pane;
let editorContent: HTMLDivElement;
let previewPane: Pane;
let previewContent: HTMLDivElement;
let markerCache: PreviewMarkerCache;
let markersPending: boolean;
let onRefreshed: () => void;

const previewRefOf = (el: HTMLDivElement | null) => ({ current: el });

const renderScrollSync = (previewEl: HTMLDivElement | null = previewPane.el) =>
  renderHook(
    ({ previewRef }) =>
      useScrollSync(GlobalCodeMirrorEditorKey.MAIN, previewRef),
    { initialProps: { previewRef: previewRefOf(previewEl) } },
  );

const advance = (ms: number) => {
  now += ms;
};

const wheelOn = (target: Element) =>
  target.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));

beforeEach(() => {
  now = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);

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

  markersPending = false;
  markerCache = mock<PreviewMarkerCache>({
    get: vi.fn(() => (markersPending ? null : MARKERS)),
    dispose: vi.fn(),
  });
  vi.mocked(createPreviewMarkerCache).mockImplementation((callback) => {
    onRefreshed = callback;
    return markerCache;
  });

  vi.mocked(measureSnapshot).mockImplementation((editorView, root, markers) =>
    createSnapshot(editorView.scrollDOM.scrollTop, root.scrollTop, markers),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useScrollSync', () => {
  it('syncs the editor to the preview, and a preview scroll that follows a wheel to the editor', () => {
    const { result } = renderScrollSync();

    editorPane.scrollTo(1000);
    result.current.scrollEditorHandler();
    expect(previewPane.writes).toEqual([expect.closeTo(2500)]);

    wheelOn(previewContent);
    advance(50);
    previewPane.scrollTo(1620);
    result.current.scrollPreviewHandler();
    expect(editorPane.writes).toEqual([expect.closeTo(600)]);
  });

  it('does not sync back to the editor when the preview moved only because of an editor sync', () => {
    const { result } = renderScrollSync();

    editorPane.scrollTo(1000);
    result.current.scrollEditorHandler();
    // The write moves the preview, which fires its scroll handler with no preview input.
    result.current.scrollPreviewHandler();
    previewPane.scrollTo(2600);
    result.current.scrollPreviewHandler();

    expect(previewPane.writes).toHaveLength(1);
    expect(editorPane.writes).toEqual([]);
  });

  it('does not sync back to the preview while the preview is operated, even when CodeMirror shifts the editor', () => {
    const { result } = renderScrollSync();

    wheelOn(previewContent);
    previewPane.scrollTo(2500);
    result.current.scrollPreviewHandler();
    expect(editorPane.writes).toEqual([expect.closeTo(1000)]);

    // CodeMirror re-measures and adjusts its own scrollTop.
    advance(20);
    editorPane.scrollTo(1012);
    result.current.scrollEditorHandler();

    expect(previewPane.writes).toEqual([]);
  });

  it('syncs an editor scroll to the preview once the preview operation has expired (e.g. a jump to a remote cursor)', () => {
    const { result } = renderScrollSync();

    wheelOn(previewContent);
    previewPane.scrollTo(2500);
    result.current.scrollPreviewHandler();

    advance(1000);
    editorPane.scrollTo(600);
    result.current.scrollEditorHandler();

    expect(previewPane.writes).toEqual([expect.closeTo(1620)]);
  });

  it('skips a write equal to the current value, and still syncs the next user scroll', () => {
    const { result } = renderScrollSync();

    editorPane.scrollTo(1000);
    previewPane.scrollTo(2500);
    result.current.scrollEditorHandler();
    expect(previewPane.writes).toEqual([]);

    editorPane.scrollTo(600);
    result.current.scrollEditorHandler();
    expect(previewPane.writes).toEqual([expect.closeTo(1620)]);
  });

  it('skips a write that differs from the current value by less than 1px', () => {
    const { result } = renderScrollSync();

    editorPane.scrollTo(1000);
    previewPane.scrollTo(2500.5);
    result.current.scrollEditorHandler();

    expect(previewPane.writes).toEqual([]);
  });

  it('does not sync a preview scroll to the editor without preview input or after the input has expired', () => {
    const { result } = renderScrollSync();

    previewPane.scrollTo(2500);
    result.current.scrollPreviewHandler();
    expect(editorPane.writes).toEqual([]);

    wheelOn(previewContent);
    advance(1000);
    previewPane.scrollTo(1620);
    result.current.scrollPreviewHandler();
    expect(editorPane.writes).toEqual([]);
  });

  it('syncs preview scrolls to the editor for as long as the pointer is held on the preview (scrollbar drag)', () => {
    const { result } = renderScrollSync();

    previewContent.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true }),
    );
    advance(5000);
    previewPane.scrollTo(2500);
    result.current.scrollPreviewHandler();
    expect(editorPane.writes).toEqual([expect.closeTo(1000)]);

    window.dispatchEvent(new PointerEvent('pointerup'));
    advance(1000);
    previewPane.scrollTo(1620);
    result.current.scrollPreviewHandler();
    expect(editorPane.writes).toHaveLength(1);
  });

  it('ends the held state on window blur when pointerup never arrives', () => {
    const { result } = renderScrollSync();

    previewContent.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true }),
    );
    window.dispatchEvent(new FocusEvent('blur'));
    advance(1000);
    previewPane.scrollTo(2500);
    result.current.scrollPreviewHandler();

    expect(editorPane.writes).toEqual([]);
  });

  it('does not enter the held state on a non-primary pointerdown, whose pointerup a context menu may swallow', () => {
    const { result } = renderScrollSync();

    previewContent.dispatchEvent(
      new PointerEvent('pointerdown', { button: 2, bubbles: true }),
    );
    advance(1000);
    editorPane.scrollTo(600);
    result.current.scrollEditorHandler();

    expect(previewPane.writes).toEqual([expect.closeTo(1620)]);
  });

  it('ends the held state on a pointerup whose propagation is stopped inside the preview', () => {
    const { result } = renderScrollSync();
    previewContent.addEventListener('pointerup', (event) =>
      event.stopPropagation(),
    );

    previewContent.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true }),
    );
    previewContent.dispatchEvent(
      new PointerEvent('pointerup', { bubbles: true }),
    );
    advance(1000);
    editorPane.scrollTo(600);
    result.current.scrollEditorHandler();

    expect(previewPane.writes).toEqual([expect.closeTo(1620)]);
  });

  it('treats keydown on document.body as preview input but not keydown inside the editor', () => {
    const { result } = renderScrollSync();

    editorContent.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }),
    );
    previewPane.scrollTo(2500);
    result.current.scrollPreviewHandler();
    expect(editorPane.writes).toEqual([]);

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }),
    );
    previewPane.scrollTo(1620);
    result.current.scrollPreviewHandler();
    expect(editorPane.writes).toEqual([expect.closeTo(600)]);
  });

  it('treats a wheel inside a preview element attached after the hook ran as preview input', () => {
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

  describe('while preview markers are being re-read', () => {
    it('defers an editor sync until the markers are refreshed', () => {
      const { result } = renderScrollSync();

      markersPending = true;
      editorPane.scrollTo(1000);
      result.current.scrollEditorHandler();
      expect(previewPane.writes).toEqual([]);

      markersPending = false;
      onRefreshed();
      expect(previewPane.writes).toEqual([expect.closeTo(2500)]);
    });

    it('defers a preview sync until the markers are refreshed, even after the input has expired', () => {
      const { result } = renderScrollSync();

      markersPending = true;
      wheelOn(previewContent);
      previewPane.scrollTo(2500);
      result.current.scrollPreviewHandler();
      expect(editorPane.writes).toEqual([]);

      advance(1000);
      markersPending = false;
      onRefreshed();
      expect(editorPane.writes).toEqual([expect.closeTo(1000)]);
    });

    it('drops a deferred editor sync when a preview wheel starts before the refresh', () => {
      const { result } = renderScrollSync();

      markersPending = true;
      editorPane.scrollTo(1000);
      result.current.scrollEditorHandler();
      wheelOn(previewContent);

      markersPending = false;
      onRefreshed();
      expect(previewPane.writes).toEqual([]);
    });

    it('runs a deferred sync only once', () => {
      const { result } = renderScrollSync();

      markersPending = true;
      editorPane.scrollTo(1000);
      result.current.scrollEditorHandler();

      markersPending = false;
      onRefreshed();
      previewPane.scrollTo(0);
      onRefreshed();
      expect(previewPane.writes).toHaveLength(1);
    });
  });

  it('removes the input listeners and disposes the marker cache on unmount', () => {
    // Window listeners outlive the hook unless removed, so the window itself is the observable boundary.
    const registration = ([type, listener, options]: Parameters<
      typeof window.addEventListener
    >) => ({
      type,
      listener,
      capture:
        typeof options === 'boolean' ? options : (options?.capture ?? false),
    });
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');

    const { unmount } = renderScrollSync();
    const registered = added.mock.calls.map(registration);
    expect(registered.length).toBeGreaterThan(0);
    expect(markerCache.dispose).not.toHaveBeenCalled();

    unmount();

    expect(removed.mock.calls.map(registration)).toEqual(
      expect.arrayContaining(registered),
    );
    expect(markerCache.dispose).toHaveBeenCalledOnce();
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
