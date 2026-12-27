import { normalizeMarkers } from './sync-map';
import type { LineMarker } from './types';

const OBSERVE_OPTIONS: MutationObserverInit = {
  subtree: true,
  childList: true,
  attributes: true,
  characterData: true,
};

const readMarkers = (
  root: HTMLElement,
  body: Element,
): readonly LineMarker[] => {
  const offset = root.scrollTop - root.getBoundingClientRect().top;
  const markers: LineMarker[] = [];
  for (const el of body.querySelectorAll('.has-data-line')) {
    const line = Number(el.getAttribute('data-line'));
    // An element without a box (e.g. inside a closed <details>) has no rect.
    const rect = el.getClientRects()[0];
    if (Number.isInteger(line) && line > 0 && rect != null) {
      markers.push({ line, top: rect.top + offset });
    }
  }
  return normalizeMarkers(markers);
};

export interface PreviewMarkerReader {
  /** Normalized markers of the preview body, in `root` scroll coordinates. */
  readonly read: (root: HTMLElement) => readonly LineMarker[];
  readonly dispose: () => void;
}

/**
 * Reading every marker is O(N), so the result is reused until the preview body
 * changes in content or size (research.md Decision 「目印の位置の使い回し」).
 */
export const createPreviewMarkerReader = (): PreviewMarkerReader => {
  let observedBody: Element | null = null;
  let width = 0;
  let height = 0;
  let markers: readonly LineMarker[] | null = null;

  const observer = new MutationObserver(() => {
    markers = null;
  });

  const read = (root: HTMLElement): readonly LineMarker[] => {
    const body = root.firstElementChild;
    if (body !== observedBody) {
      observer.disconnect();
      observedBody = body;
      markers = null;
      if (body != null) {
        observer.observe(body, OBSERVE_OPTIONS);
      }
    }
    if (body == null) {
      return [];
    }

    const rect = body.getBoundingClientRect();
    if (markers == null || rect.width !== width || rect.height !== height) {
      width = rect.width;
      height = rect.height;
      markers = readMarkers(root, body);
    }
    return markers;
  };

  return { read, dispose: () => observer.disconnect() };
};
