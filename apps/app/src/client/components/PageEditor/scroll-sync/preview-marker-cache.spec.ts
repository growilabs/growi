// @vitest-environment happy-dom

import { createPreviewMarkerCache } from './preview-marker-cache';
import type { LineMarker } from './types';

interface MarkerSpec {
  readonly line: string;
  /** Viewport top of the first client rect; null for an element without a box. */
  readonly top: number | null;
}

const ROOT_TOP = 40;
const SCROLL_TOP = 200;

const rectList = (tops: readonly number[]): DOMRectList => {
  const rects = tops.map((top) => new DOMRect(0, top, 100, 10));
  return Object.assign(rects, {
    item: (index: number) => rects[index] ?? null,
  });
};

const createMarker = (spec: MarkerSpec): HTMLElement => {
  const el = document.createElement('p');
  el.className = 'has-data-line';
  el.setAttribute('data-line', spec.line);
  vi.spyOn(el, 'getClientRects').mockImplementation(() =>
    rectList(spec.top == null ? [] : [spec.top]),
  );
  vi.spyOn(el, 'getBoundingClientRect');
  return el;
};

const createBody = (
  specs: readonly MarkerSpec[],
  size = { width: 600, height: 3000 },
) => {
  const body = document.createElement('div');
  const markers = specs.map(createMarker);
  body.append(...markers);
  const bodySize = { ...size };
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(
    () =>
      new DOMRect(0, ROOT_TOP - SCROLL_TOP, bodySize.width, bodySize.height),
  );
  return { body, markers, bodySize };
};

const createPreview = (specs: readonly MarkerSpec[]) => {
  const root = document.createElement('div');
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, ROOT_TOP, 600, 800),
  );
  const created = createBody(specs);
  root.append(created.body);
  root.scrollTop = SCROLL_TOP;
  document.body.append(root);
  return { root, ...created };
};

// Viewport top for a marker at `top` in root scroll coordinates.
const viewportTop = (top: number): number => top + ROOT_TOP - SCROLL_TOP;

const DEFAULT_SPECS: readonly MarkerSpec[] = [
  { line: '3', top: viewportTop(100) },
  { line: '8', top: viewportTop(300) },
  { line: '15', top: viewportTop(700) },
];
const DEFAULT_MARKERS: readonly LineMarker[] = [
  { line: 3, top: 100 },
  { line: 8, top: 300 },
  { line: 15, top: 700 },
];

const markerReadCount = (markers: readonly HTMLElement[]): number =>
  markers.reduce(
    (sum, el) =>
      sum +
      vi.mocked(el.getClientRects).mock.calls.length +
      vi.mocked(el.getBoundingClientRect).mock.calls.length,
    0,
  );

// happy-dom delivers MutationObserver records from a real (unfaked) timeout.
const flushMutations = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

const nextFrame = () => {
  vi.advanceTimersToNextFrame();
};

describe('createPreviewMarkerCache', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['requestAnimationFrame', 'cancelAnimationFrame'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  // Reads once and returns the cache with the preview whose markers are cached.
  const setupWarm = (specs: readonly MarkerSpec[] = DEFAULT_SPECS) => {
    const onRefreshed = vi.fn();
    const cache = createPreviewMarkerCache(onRefreshed);
    const preview = createPreview(specs);
    cache.get(preview.root);
    nextFrame();
    onRefreshed.mockClear();
    return { cache, onRefreshed, ...preview };
  };

  it('returns null first without reading markers, then re-reads once on the next frame', () => {
    const onRefreshed = vi.fn();
    const cache = createPreviewMarkerCache(onRefreshed);
    const { root, markers } = createPreview(DEFAULT_SPECS);

    expect(cache.get(root)).toBeNull();
    expect(markerReadCount(markers)).toBe(0);
    expect(onRefreshed).not.toHaveBeenCalled();

    nextFrame();

    expect(onRefreshed).toHaveBeenCalledTimes(1);
    expect(cache.get(root)).toEqual(DEFAULT_MARKERS);
  });

  it('returns null on the first get without reading the body layout', () => {
    const cache = createPreviewMarkerCache(vi.fn());
    const { root, body } = createPreview(DEFAULT_SPECS);

    expect(cache.get(root)).toBeNull();
    expect(body.getBoundingClientRect).not.toHaveBeenCalled();
  });

  it('returns the cached markers on every later get without reading markers', () => {
    const { cache, onRefreshed, root, markers } = setupWarm();
    const readsAfterRefresh = markerReadCount(markers);

    for (let i = 0; i < 10; i++) {
      expect(cache.get(root)).toEqual(DEFAULT_MARKERS);
    }
    nextFrame();

    expect(markerReadCount(markers)).toBe(readsAfterRefresh);
    expect(onRefreshed).not.toHaveBeenCalled();
  });

  it('calls getClientRects once per marker and never getBoundingClientRect on markers', () => {
    const { markers } = setupWarm();

    for (const el of markers) {
      expect(el.getClientRects).toHaveBeenCalledTimes(1);
      expect(el.getBoundingClientRect).not.toHaveBeenCalled();
    }
  });

  it('normalizes the markers it reads', () => {
    const { cache, root } = setupWarm([
      { line: '3', top: viewportTop(100) },
      // Not below the previous marker: dropped by normalizeMarkers.
      { line: '5', top: viewportTop(100) },
      { line: '8', top: viewportTop(300) },
    ]);

    expect(cache.get(root)).toEqual([
      { line: 3, top: 100 },
      { line: 8, top: 300 },
    ]);
  });

  it('excludes elements whose data-line is not a positive integer or that have no box', () => {
    const { cache, root } = setupWarm([
      { line: '3', top: viewportTop(100) },
      { line: '0', top: viewportTop(150) },
      { line: '-4', top: viewportTop(160) },
      { line: '4.5', top: viewportTop(170) },
      { line: 'abc', top: viewportTop(180) },
      { line: '', top: viewportTop(190) },
      { line: '6', top: null },
      { line: '8', top: viewportTop(300) },
    ]);

    expect(cache.get(root)).toEqual([
      { line: 3, top: 100 },
      { line: 8, top: 300 },
    ]);
  });

  describe('after the preview changes', () => {
    it.each([
      [
        'a descendant is added',
        (body: HTMLElement) => body.append(document.createElement('p')),
      ],
      [
        'a descendant is removed',
        (body: HTMLElement) => body.lastElementChild?.remove(),
      ],
      [
        'an attribute of a descendant changes',
        (body: HTMLElement) =>
          body.firstElementChild?.setAttribute('data-line', '4'),
      ],
      [
        'text of a descendant changes',
        (body: HTMLElement) => {
          const text = body.firstElementChild?.appendChild(
            document.createTextNode('a'),
          );
          // Settle the childList record first so only characterData is left.
          return flushMutations().then(() => {
            if (text != null) text.data = 'b';
          });
        },
      ],
    ])('returns null and re-reads on the next frame when %s', async (_, mutate) => {
      const { cache, onRefreshed, root, body } = setupWarm();

      await mutate(body);
      await flushMutations();

      expect(cache.get(root)).toBeNull();
      nextFrame();
      expect(onRefreshed).toHaveBeenCalled();
      expect(cache.get(root)).not.toBeNull();
    });

    it('returns null without reading the body layout after a mutation', async () => {
      const { cache, root, body } = setupWarm();
      body.append(document.createElement('p'));
      await flushMutations();
      vi.mocked(body.getBoundingClientRect).mockClear();

      expect(cache.get(root)).toBeNull();
      expect(body.getBoundingClientRect).not.toHaveBeenCalled();
    });

    it('re-reads on the next frame after a mutation even without a get', async () => {
      const { cache, onRefreshed, root, body } = setupWarm();

      body.append(createMarker({ line: '20', top: viewportTop(900) }));
      await flushMutations();
      nextFrame();

      expect(onRefreshed).toHaveBeenCalledTimes(1);
      expect(cache.get(root)).toEqual([
        ...DEFAULT_MARKERS,
        { line: 20, top: 900 },
      ]);
    });

    it.each([
      ['width', { width: 500, height: 3000 }],
      ['height', { width: 600, height: 3400 }],
    ])('returns null and re-reads on the next frame when the body %s changes', (_, size) => {
      const { cache, onRefreshed, root, bodySize } = setupWarm();

      Object.assign(bodySize, size);

      expect(cache.get(root)).toBeNull();
      nextFrame();
      expect(onRefreshed).toHaveBeenCalledTimes(1);
      expect(cache.get(root)).toEqual(DEFAULT_MARKERS);
    });

    it('returns null and re-reads the new body when the body element is replaced', async () => {
      const { cache, onRefreshed, root, body } = setupWarm();
      const next = createBody([{ line: '2', top: viewportTop(50) }]);

      body.replaceWith(next.body);
      await flushMutations();

      expect(cache.get(root)).toBeNull();
      nextFrame();
      expect(onRefreshed).toHaveBeenCalledTimes(1);
      expect(cache.get(root)).toEqual([{ line: 2, top: 50 }]);
    });

    it('observes the new body once the body element is replaced', async () => {
      const { cache, onRefreshed, root, body } = setupWarm();
      const next = createBody([{ line: '2', top: viewportTop(50) }]);
      body.replaceWith(next.body);
      cache.get(root);
      nextFrame();
      await flushMutations();
      nextFrame();
      onRefreshed.mockClear();

      next.body.append(createMarker({ line: '9', top: viewportTop(400) }));
      await flushMutations();

      expect(cache.get(root)).toBeNull();
      nextFrame();
      expect(onRefreshed).toHaveBeenCalledTimes(1);
      expect(cache.get(root)).toEqual([
        { line: 2, top: 50 },
        { line: 9, top: 400 },
      ]);
    });
  });

  it('re-reads only once for several changes and gets within one frame', async () => {
    const { cache, onRefreshed, root, body, bodySize, markers } = setupWarm();
    const readsBefore = markerReadCount(markers);

    body.firstElementChild?.setAttribute('title', 'x');
    await flushMutations();
    cache.get(root);
    body.append(document.createElement('p'));
    await flushMutations();
    bodySize.height = 3100;
    cache.get(root);
    cache.get(root);
    nextFrame();

    expect(onRefreshed).toHaveBeenCalledTimes(1);
    expect(markerReadCount(markers) - readsBefore).toBe(markers.length);
  });

  it('does not re-read again for mutations made before a re-read but reported after it', async () => {
    const { cache, onRefreshed, root, body, bodySize } = setupWarm();

    // The body grows in the same task, so get schedules the re-read before
    // the mutation is reported.
    body.append(createMarker({ line: '20', top: viewportTop(900) }));
    bodySize.height = 3400;
    expect(cache.get(root)).toBeNull();
    nextFrame();
    await flushMutations();
    nextFrame();

    expect(onRefreshed).toHaveBeenCalledTimes(1);
    expect(cache.get(root)).toEqual([
      ...DEFAULT_MARKERS,
      { line: 20, top: 900 },
    ]);
  });

  it('returns null without scheduling a re-read while the preview has no body', () => {
    const onRefreshed = vi.fn();
    const cache = createPreviewMarkerCache(onRefreshed);
    const root = document.createElement('div');

    expect(cache.get(root)).toBeNull();
    nextFrame();

    expect(onRefreshed).not.toHaveBeenCalled();
  });

  describe('dispose', () => {
    it('cancels a scheduled re-read', () => {
      const onRefreshed = vi.fn();
      const cache = createPreviewMarkerCache(onRefreshed);
      const { root, markers } = createPreview(DEFAULT_SPECS);
      cache.get(root);

      cache.dispose();
      nextFrame();

      expect(onRefreshed).not.toHaveBeenCalled();
      expect(markerReadCount(markers)).toBe(0);
    });

    it('ignores later mutations', async () => {
      const { cache, onRefreshed, body, markers } = setupWarm();
      const readsBefore = markerReadCount(markers);

      cache.dispose();
      body.append(document.createElement('p'));
      await flushMutations();
      nextFrame();

      expect(onRefreshed).not.toHaveBeenCalled();
      expect(markerReadCount(markers)).toBe(readsBefore);
    });
  });
});
