// @vitest-environment happy-dom

import type { EditorView } from '@growi/editor';
import { GlobalCodeMirrorEditorKey } from '@growi/editor';
import {
  type CodeMirrorEditorResult,
  useCodeMirrorEditorIsolated,
} from '@growi/editor/dist/client/stores/codemirror-editor';
import { renderHook } from '@testing-library/react';
import { mock } from 'vitest-mock-extended';

import { useScrollSync } from './index';

vi.mock('@growi/editor/dist/client/stores/codemirror-editor', () => ({
  useCodeMirrorEditorIsolated: vi.fn(),
}));

type BlockInfo = ReturnType<EditorView['lineBlockAt']>;
type Doc = EditorView['state']['doc'];
type Line = ReturnType<Doc['line']>;

// Geometry: editor lines are 20px tall and 10 characters long. Marker i is on
// editor line 2 + 3i and 100 + 60i px into the preview, so both panes have
// about the same height and every sync moves the target by more than 1px.
const LINE_HEIGHT = 20;
const LINE_LENGTH = 10;
const VIEWPORT_HEIGHT = 500;
const EDITOR_PAST_END = VIEWPORT_HEIGHT - LINE_HEIGHT;
const EDITOR_RECT_TOP = 50;
const PREVIEW_RECT_TOP = 100;
const PREVIEW_PADDING_BOTTOM = 400;
const PREVIEW_WIDTH = 600;
const FRAME_MS = 16;
const SYNCS_PER_SIDE = 200;
const SCROLL_STEP = 50;

const markerLine = (i: number) => 2 + 3 * i;
const markerTop = (i: number) => 100 + 60 * i;

const rectList = (rects: readonly DOMRect[]): DOMRectList =>
  Object.assign([...rects], {
    item: (index: number) => rects[index] ?? null,
  });

const defineScrollable = (
  el: HTMLElement,
  scrollHeight: number,
): { readonly get: () => number; readonly set: (v: number) => void } => {
  let scrollTop = 0;
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (next: number) => {
      scrollTop = next;
    },
  });
  Object.defineProperty(el, 'clientHeight', { value: VIEWPORT_HEIGHT });
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight });
  return {
    get: () => scrollTop,
    set: (next) => {
      scrollTop = next;
    },
  };
};

type Phase = 'handler' | 'frame' | 'idle';

interface MarkerRead {
  readonly phase: Phase;
  readonly frame: number;
  readonly method: 'getClientRects' | 'getBoundingClientRect';
}

const setup = (markerCount: number) => {
  let now = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);

  let phase: Phase = 'idle';
  let frame = 0;
  const markerReads: MarkerRead[] = [];
  let lineBlockAtCalls = 0;

  // Editor
  const lineCount = markerLine(markerCount - 1) + 2;
  const docLength = lineCount * LINE_LENGTH - 1;
  const editorContentHeight = lineCount * LINE_HEIGHT;
  const scrollDOM = document.createElement('div');
  const editorScroll = defineScrollable(
    scrollDOM,
    editorContentHeight + EDITOR_PAST_END,
  );
  const doc = mock<Doc>({
    lines: lineCount,
    length: docLength,
    line: (n: number) => mock<Line>({ from: (n - 1) * LINE_LENGTH }),
  });
  const view = Object.assign(
    mock<EditorView>({
      lineBlockAt: (pos: number) => {
        lineBlockAtCalls++;
        const top = Math.floor(pos / LINE_LENGTH) * LINE_HEIGHT;
        return mock<BlockInfo>({ top, bottom: top + LINE_HEIGHT });
      },
    }),
    // DOM elements and CodeMirror state do not fit mock()'s deep-partial overrides.
    { scrollDOM, state: mock<EditorView['state']>({ doc }) },
  );
  Object.defineProperty(view, 'documentTop', {
    get: () => EDITOR_RECT_TOP - editorScroll.get(),
  });
  vi.mocked(useCodeMirrorEditorIsolated).mockReturnValue({
    data: Object.assign(mock<NonNullable<CodeMirrorEditorResult['data']>>(), {
      view,
    }),
  });

  // Preview: root > body > markers
  const previewContentHeight = markerTop(markerCount - 1) + 100;
  const bodyHeight = previewContentHeight + PREVIEW_PADDING_BOTTOM;
  const root = document.createElement('div');
  const previewScroll = defineScrollable(root, bodyHeight);
  const body = document.createElement('div');
  body.style.paddingBottom = `${PREVIEW_PADDING_BOTTOM}px`;
  body.innerHTML = Array.from(
    { length: markerCount },
    (_, i) => `<p class="has-data-line" data-line="${markerLine(i)}">p</p>`,
  ).join('');
  root.append(body);
  document.body.append(scrollDOM, root);

  const markerEls = Array.from(body.children);
  const markerIndex = new Map(markerEls.map((el, i) => [el, i]));
  const rectOf = (el: Element): DOMRect | null => {
    if (el === scrollDOM) {
      return new DOMRect(0, EDITOR_RECT_TOP, 600, VIEWPORT_HEIGHT);
    }
    if (el === root) {
      return new DOMRect(0, PREVIEW_RECT_TOP, PREVIEW_WIDTH, VIEWPORT_HEIGHT);
    }
    const viewportTop = (top: number) =>
      PREVIEW_RECT_TOP + top - previewScroll.get();
    if (el === body) {
      return new DOMRect(0, viewportTop(0), PREVIEW_WIDTH, bodyHeight);
    }
    const i = markerIndex.get(el);
    return i == null
      ? null
      : new DOMRect(0, viewportTop(markerTop(i)), PREVIEW_WIDTH, 40);
  };
  const recordMarkerRead = (el: Element, method: MarkerRead['method']) => {
    if (markerIndex.has(el)) {
      markerReads.push({ phase, frame, method });
    }
  };
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: Element) {
      recordMarkerRead(this, 'getBoundingClientRect');
      return rectOf(this) ?? new DOMRect();
    },
  );
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (
    this: Element,
  ) {
    recordMarkerRead(this, 'getClientRects');
    const rect = rectOf(this);
    return rectList(rect == null ? [] : [rect]);
  });

  const previewRef = { current: root };
  const { result, unmount } = renderHook(() =>
    useScrollSync(GlobalCodeMirrorEditorKey.MAIN, previewRef),
  );

  /**
   * Scrolls the source pane, calls its handler, and advances one frame so that
   * a sync deferred for a marker re-read also runs.
   * Returns the lineBlockAt calls made for this sync.
   */
  const scrollAndSync = (
    source: 'editor' | 'preview',
    scrollTop: number,
  ): number => {
    lineBlockAtCalls = 0;
    (source === 'editor' ? editorScroll : previewScroll).set(scrollTop);

    phase = 'handler';
    if (source === 'editor') {
      result.current.scrollEditorHandler();
    } else {
      result.current.scrollPreviewHandler();
    }

    phase = 'frame';
    frame++;
    now += FRAME_MS;
    vi.advanceTimersToNextFrame();
    phase = 'idle';

    return lineBlockAtCalls;
  };

  return {
    root,
    body,
    markerEls,
    editorScroll,
    previewScroll,
    markerReads,
    currentFrame: () => frame,
    scrollAndSync,
    unmount,
  };
};

// happy-dom delivers MutationObserver records from a real (unfaked) timeout.
const flushMutations = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

describe('scroll sync cost (Req 4.8)', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['requestAnimationFrame', 'cancelAnimationFrame'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it.each([
    350, 1000, 5000,
  ])('with %i markers, each sync reads no marker element and calls lineBlockAt O(log N) times; markers are re-read only once per preview change', async (markerCount) => {
    const preview = setup(markerCount);
    const maxLineBlockAtCalls = Math.ceil(Math.log2(markerCount + 3)) + 3;
    const lineBlockAtCallsPerSync: number[] = [];

    // Each sync must move the target, including a sync deferred to the re-read frame.
    const syncEditor = (from: number, to: number) => {
      for (let i = from; i <= to; i++) {
        const before = preview.previewScroll.get();
        lineBlockAtCallsPerSync.push(
          preview.scrollAndSync('editor', i * SCROLL_STEP),
        );
        expect(preview.previewScroll.get()).not.toBe(before);
      }
    };
    const syncPreview = (from: number, to: number) => {
      for (let i = from; i <= to; i++) {
        const before = preview.editorScroll.get();
        lineBlockAtCallsPerSync.push(
          preview.scrollAndSync('preview', i * SCROLL_STEP),
        );
        expect(preview.editorScroll.get()).not.toBe(before);
      }
    };

    const half = SYNCS_PER_SIDE / 2;
    syncEditor(1, half);
    preview.markerEls[Math.floor(markerCount / 2)].append(
      document.createElement('span'),
    );
    await flushMutations();
    const mutationFrame = preview.currentFrame() + 1;
    syncEditor(half + 1, SYNCS_PER_SIDE);

    preview.body.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    syncPreview(1, SYNCS_PER_SIDE);

    // No marker read inside a handler; markers are read in exactly two
    // re-reads (the first one and the one after the mutation), one
    // getClientRects per marker each.
    expect(
      preview.markerReads.filter((read) => read.phase !== 'frame').length,
    ).toBe(0);
    expect(
      preview.markerReads.filter((read) => read.method !== 'getClientRects')
        .length,
    ).toBe(0);
    const readsPerFrame = new Map<number, number>();
    for (const { frame } of preview.markerReads) {
      readsPerFrame.set(frame, (readsPerFrame.get(frame) ?? 0) + 1);
    }
    expect([...readsPerFrame]).toEqual([
      [1, markerCount],
      [mutationFrame, markerCount],
    ]);

    expect(lineBlockAtCallsPerSync).toHaveLength(SYNCS_PER_SIDE * 2);
    expect(Math.max(...lineBlockAtCallsPerSync)).toBeLessThanOrEqual(
      maxLineBlockAtCalls,
    );

    preview.unmount();
  });
});
