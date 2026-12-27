import type { LineMarker, ScrollSide, ScrollSyncSnapshot } from './types';

// The head point {0, 0} stands for the start of line 1, so it is the first
// marker every kept marker must exceed.
const HEAD_MARKER: LineMarker = { line: 1, top: 0 };

/** Keeps only markers strictly greater than the last kept one in both line and top. */
export const normalizeMarkers = (
  markers: readonly LineMarker[],
): readonly LineMarker[] => {
  const kept: LineMarker[] = [];
  let last = HEAD_MARKER;
  for (const marker of markers) {
    if (marker.line > last.line && marker.top > last.top) {
      kept.push(marker);
      last = marker;
    }
  }
  return kept;
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

// Length of the prefix of `markers` satisfying `isInRange`; the predicate is
// monotone because normalized markers ascend in both line and top.
const inRangePrefixLength = (
  markers: readonly LineMarker[],
  isInRange: (marker: LineMarker) => boolean,
): number => {
  let lo = 0;
  let hi = markers.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (isInRange(markers[mid])) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
};

/**
 * Maps `position` on the `from` axis to the other axis by linear interpolation
 * over the point sequence: head, in-range markers, content end (when strictly
 * before the last point on both axes), and last point. Points are evaluated on
 * demand so only O(log N) `editorTopOfLine` calls are made (design.md sync-map).
 */
export const mapPosition = (
  snapshot: ScrollSyncSnapshot,
  position: number,
  from: ScrollSide,
): number => {
  const { editor, preview, markers, editorLineCount, editorTopOfLine } =
    snapshot;

  const markerCount = inRangePrefixLength(
    markers,
    (m) => m.line <= editorLineCount && m.top < preview.contentEnd,
  );
  const includesContentEnd =
    editor.contentEnd < editor.scrollHeight &&
    preview.contentEnd < preview.scrollHeight;
  const lastIndex = markerCount + (includesContentEnd ? 2 : 1);

  const valueAt = (k: number, side: ScrollSide): number => {
    if (k === 0) {
      return 0;
    }
    if (k === lastIndex) {
      return snapshot[side].scrollHeight;
    }
    if (k > markerCount) {
      return snapshot[side].contentEnd;
    }
    const marker = markers[k - 1];
    return side === 'editor' ? editorTopOfLine(marker.line) : marker.top;
  };

  const to: ScrollSide = from === 'editor' ? 'preview' : 'editor';
  const p = clamp(position, 0, snapshot[from].scrollHeight);

  // Largest segment start k in [0, lastIndex - 1] with valueAt(k) <= p.
  let lo = 0;
  let hi = lastIndex - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (valueAt(mid, from) <= p) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const fromStart = valueAt(lo, from);
  const fromEnd = valueAt(lo + 1, from);
  const toStart = valueAt(lo, to);
  if (fromEnd <= fromStart) {
    return toStart;
  }
  const toEnd = valueAt(lo + 1, to);
  return (
    toStart + ((p - fromStart) / (fromEnd - fromStart)) * (toEnd - toStart)
  );
};
