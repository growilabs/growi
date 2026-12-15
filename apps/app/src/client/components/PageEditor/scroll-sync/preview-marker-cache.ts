import { previewBodyOf } from './measure';
import { normalizeMarkers } from './sync-map';
import type { LineMarker } from './types';

export interface PreviewMarkerCache {
  /**
   * Normalized markers of the preview body, in `root` scroll coordinates.
   * Never reads marker elements: returns null while a re-read is pending (scheduled for the next frame).
   * Also returns null, without scheduling, when `root` has no body element or after `dispose`.
   */
  readonly get: (root: HTMLElement) => readonly LineMarker[] | null;
  readonly dispose: () => void;
}

interface CachedMarkers {
  readonly body: Element;
  readonly width: number;
  readonly height: number;
  readonly markers: readonly LineMarker[];
}

const OBSERVE_OPTIONS: MutationObserverInit = {
  subtree: true,
  childList: true,
  attributes: true,
  characterData: true,
};

const parseLine = (el: Element): number | null => {
  const line = Number(el.getAttribute('data-line'));
  return Number.isInteger(line) && line > 0 ? line : null;
};

const readMarkers = (root: HTMLElement, body: Element): CachedMarkers => {
  const rootTop = root.getBoundingClientRect().top;
  const { scrollTop } = root;
  const markers: LineMarker[] = [];
  for (const el of body.querySelectorAll('.has-data-line')) {
    const line = parseLine(el);
    if (line == null) continue;
    // getClientRects only, never getBoundingClientRect (design.md preview-marker-cache).
    const rects = el.getClientRects();
    if (rects.length === 0) continue;
    markers.push({ line, top: rects[0].top - rootTop + scrollTop });
  }
  const { width, height } = body.getBoundingClientRect();
  return { body, width, height, markers: normalizeMarkers(markers) };
};

/** `onRefreshed` is called after each re-read. */
export const createPreviewMarkerCache = (
  onRefreshed: () => void,
): PreviewMarkerCache => {
  let cached: CachedMarkers | null = null;
  let mutated = false;
  let lastRoot: HTMLElement | null = null;
  let observedBody: Element | null = null;
  let frameId: number | null = null;
  let disposed = false;

  const reread = () => {
    frameId = null;
    const body = lastRoot == null ? null : previewBodyOf(lastRoot);
    if (lastRoot == null || body == null) return;
    observe(body);
    // Records queued before this read are already reflected in it; dropping
    // them keeps their late delivery from scheduling a redundant re-read.
    observer.takeRecords();
    mutated = false;
    cached = readMarkers(lastRoot, body);
    onRefreshed();
  };

  const schedule = () => {
    if (disposed || frameId != null) return;
    frameId = requestAnimationFrame(reread);
  };

  const observer = new MutationObserver(() => {
    mutated = true;
    schedule();
  });

  const observe = (body: Element) => {
    if (body === observedBody) return;
    observer.disconnect();
    observer.observe(body, OBSERVE_OPTIONS);
    observedBody = body;
  };

  const get = (root: HTMLElement): readonly LineMarker[] | null => {
    if (disposed) return null;
    const body = previewBodyOf(root);
    if (body == null) return null;
    lastRoot = root;
    observe(body);
    // Checks needing no layout go first: right after a mutation, reading the
    // body rect would force the O(N) layout inside the sync instead of the
    // re-read (design.md Performance Tests).
    if (cached == null || cached.body !== body || mutated) {
      schedule();
      return null;
    }
    const { width, height } = body.getBoundingClientRect();
    if (cached.width !== width || cached.height !== height) {
      schedule();
      return null;
    }
    return cached.markers;
  };

  const dispose = () => {
    disposed = true;
    observer.disconnect();
    observedBody = null;
    if (frameId != null) {
      cancelAnimationFrame(frameId);
      frameId = null;
    }
  };

  return { get, dispose };
};
