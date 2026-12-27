import { mapPosition, normalizeMarkers } from './sync-map';
import type { LineMarker, ScrollSide, ScrollSyncSnapshot } from './types';

const LINE_HEIGHT = 20;

interface SnapshotParams {
  readonly markers?: readonly LineMarker[];
  readonly editorLineCount?: number;
  readonly editorContentEnd?: number;
  readonly editorScrollHeight?: number;
  readonly previewContentEnd?: number;
  readonly previewScrollHeight?: number;
  readonly editorTopOfLine?: (line: number) => number;
}

const snapshotOf = (params: SnapshotParams = {}): ScrollSyncSnapshot => {
  const editorLineCount = params.editorLineCount ?? 50;
  const editorContentEnd =
    params.editorContentEnd ?? editorLineCount * LINE_HEIGHT;
  const previewContentEnd = params.previewContentEnd ?? 2000;
  return {
    editor: {
      scrollTop: 0,
      viewportHeight: 100,
      contentEnd: editorContentEnd,
      scrollHeight: params.editorScrollHeight ?? editorContentEnd + 500,
    },
    preview: {
      scrollTop: 0,
      viewportHeight: 100,
      contentEnd: previewContentEnd,
      scrollHeight: params.previewScrollHeight ?? previewContentEnd + 1000,
    },
    markers: params.markers ?? [],
    editorLineCount,
    editorTopOfLine:
      params.editorTopOfLine ?? ((line: number) => (line - 1) * LINE_HEIGHT),
  };
};

const otherSide = (side: ScrollSide): ScrollSide =>
  side === 'editor' ? 'preview' : 'editor';

// Upper bound on the mapping's slope, from the point sequence design.md
// defines (head, in-range markers, content end when strictly before the last
// point on both axes, last point).
const maxSlopeBound = (
  snapshot: ScrollSyncSnapshot,
  from: ScrollSide,
): number => {
  const to = otherSide(from);
  const { editor, preview } = snapshot;
  const markerPoints = snapshot.markers
    .filter(
      (m) => m.line <= snapshot.editorLineCount && m.top < preview.contentEnd,
    )
    .map((m) => ({ editor: snapshot.editorTopOfLine(m.line), preview: m.top }));
  const includesContentEnd =
    editor.contentEnd < editor.scrollHeight &&
    preview.contentEnd < preview.scrollHeight;
  const points = [
    { editor: 0, preview: 0 },
    ...markerPoints,
    ...(includesContentEnd
      ? [{ editor: editor.contentEnd, preview: preview.contentEnd }]
      : []),
    { editor: editor.scrollHeight, preview: preview.scrollHeight },
  ];
  let maxSlope = 0;
  for (let i = 1; i < points.length; i++) {
    const dFrom = points[i][from] - points[i - 1][from];
    const dTo = points[i][to] - points[i - 1][to];
    if (dFrom > 0) {
      maxSlope = Math.max(maxSlope, dTo / dFrom);
    }
  }
  return maxSlope;
};

const expectContinuousAndMonotonic = (
  snapshot: ScrollSyncSnapshot,
  from: ScrollSide,
): void => {
  const end = snapshot[from].scrollHeight;
  const steps = 2000;
  const step = end / steps;
  // A jump anywhere would exceed what the steepest segment allows per step.
  const maxDelta = maxSlopeBound(snapshot, from) * step + 1e-9;
  let prev = mapPosition(snapshot, 0, from);
  for (let i = 1; i <= steps; i++) {
    const value = mapPosition(snapshot, i * step, from);
    expect(value).toBeGreaterThanOrEqual(prev);
    expect(value - prev).toBeLessThanOrEqual(maxDelta);
    prev = value;
  }
};

describe('normalizeMarkers', () => {
  it('keeps only markers strictly increasing in both line and top', () => {
    const markers: LineMarker[] = [
      { line: 1, top: 10 }, // line 1 is the head point
      { line: 2, top: 0 }, // top <= 0
      { line: 3, top: -5 }, // top <= 0
      { line: 4, top: 100 },
      { line: 4, top: 120 }, // nested block on the same line
      { line: 6, top: 90 }, // top decreases
      { line: 3, top: 150 }, // line decreases
      { line: 7, top: 100 }, // same top as the last kept marker
      { line: 8, top: 200 },
    ];
    expect(normalizeMarkers(markers)).toEqual([
      { line: 4, top: 100 },
      { line: 8, top: 200 },
    ]);
  });

  it('keeps the outer (first) block of nested blocks starting on the same line', () => {
    const markers: LineMarker[] = [
      { line: 3, top: 40 },
      { line: 3, top: 60 },
      { line: 3, top: 80 },
      { line: 9, top: 300 },
    ];
    expect(normalizeMarkers(markers)).toEqual([
      { line: 3, top: 40 },
      { line: 9, top: 300 },
    ]);
  });

  it('returns an empty list when nothing is usable', () => {
    expect(normalizeMarkers([])).toEqual([]);
    expect(normalizeMarkers([{ line: 1, top: 50 }])).toEqual([]);
  });
});

describe('mapPosition', () => {
  it('interpolates linearly within a segment in both directions', () => {
    // marker point: editor (11 - 1) * 20 = 200, preview 500
    const snapshot = snapshotOf({ markers: [{ line: 11, top: 500 }] });
    expect(mapPosition(snapshot, 100, 'editor')).toBeCloseTo(250);
    expect(mapPosition(snapshot, 200, 'editor')).toBeCloseTo(500);
    expect(mapPosition(snapshot, 250, 'preview')).toBeCloseTo(100);
    expect(mapPosition(snapshot, 500, 'preview')).toBeCloseTo(200);
  });

  it('maps the head points to each other', () => {
    const snapshot = snapshotOf({ markers: [{ line: 11, top: 500 }] });
    expect(mapPosition(snapshot, 0, 'editor')).toBe(0);
    expect(mapPosition(snapshot, 0, 'preview')).toBe(0);
  });

  it('maps the content ends and the scroll heights to each other, and the padding by its height ratio', () => {
    const snapshot = snapshotOf({
      markers: [{ line: 11, top: 500 }],
      editorLineCount: 50, // editor contentEnd 1000
      editorScrollHeight: 1500,
      previewContentEnd: 2000,
      previewScrollHeight: 3000,
    });
    expect(mapPosition(snapshot, 1000, 'editor')).toBeCloseTo(2000);
    expect(mapPosition(snapshot, 1500, 'editor')).toBeCloseTo(3000);
    expect(mapPosition(snapshot, 1250, 'editor')).toBeCloseTo(2500);
    expect(mapPosition(snapshot, 2000, 'preview')).toBeCloseTo(1000);
    expect(mapPosition(snapshot, 3000, 'preview')).toBeCloseTo(1500);
    expect(mapPosition(snapshot, 2500, 'preview')).toBeCloseTo(1250);
  });

  it('maps the scroll heights to each other without dividing by zero when a pane has no padding', () => {
    const cases = [
      { editorScrollHeight: 1500, previewScrollHeight: 2000 },
      { editorScrollHeight: 1000, previewScrollHeight: 3000 },
      { editorScrollHeight: 1000, previewScrollHeight: 2000 },
    ];
    for (const { editorScrollHeight, previewScrollHeight } of cases) {
      const snapshot = snapshotOf({
        markers: [{ line: 11, top: 500 }],
        editorLineCount: 50, // editor contentEnd 1000
        editorScrollHeight,
        previewContentEnd: 2000,
        previewScrollHeight,
      });
      expect(mapPosition(snapshot, editorScrollHeight, 'editor')).toBeCloseTo(
        previewScrollHeight,
      );
      expect(mapPosition(snapshot, previewScrollHeight, 'preview')).toBeCloseTo(
        editorScrollHeight,
      );
      for (const from of ['editor', 'preview'] as const) {
        const end = snapshot[from].scrollHeight;
        for (let p = 0; p <= end; p += end / 100) {
          expect(Number.isFinite(mapPosition(snapshot, p, from))).toBe(true);
        }
        expectContinuousAndMonotonic(snapshot, from);
      }
    }
  });

  it('is continuous and monotonic across nested blocks starting on the same line', () => {
    // blockquote > paragraph: both start on line 5
    const markers = normalizeMarkers([
      { line: 3, top: 60 },
      { line: 5, top: 200 },
      { line: 5, top: 220 },
      { line: 9, top: 600 },
      { line: 20, top: 1200 },
    ]);
    const snapshot = snapshotOf({ markers });
    for (const from of ['editor', 'preview'] as const) {
      expectContinuousAndMonotonic(snapshot, from);
    }
    // editor top of line 5 = 80 maps to the outer block's top
    expect(mapPosition(snapshot, 80, 'editor')).toBeCloseTo(200);
  });

  it('does not use markers beyond editorLineCount or at or after preview.contentEnd', () => {
    const inRange: LineMarker[] = [
      { line: 11, top: 500 },
      { line: 21, top: 900 },
    ];
    const reference = snapshotOf({ markers: inRange, editorLineCount: 30 });

    const beyondLineCount = snapshotOf({
      markers: [...inRange, { line: 31, top: 1500 }],
      editorLineCount: 30,
    });
    const beyondContentEnd = snapshotOf({
      markers: [...inRange, { line: 25, top: 2000 }, { line: 26, top: 2400 }],
      editorLineCount: 30,
    });

    for (const snapshot of [beyondLineCount, beyondContentEnd]) {
      for (const from of ['editor', 'preview'] as const) {
        const end = snapshot[from].scrollHeight;
        for (let p = 0; p <= end; p += end / 50) {
          expect(mapPosition(snapshot, p, from)).toBeCloseTo(
            mapPosition(reference, p, from),
          );
        }
      }
    }
  });

  it('maps by the head, content-end, and last points when there are no markers', () => {
    const snapshot = snapshotOf({
      editorLineCount: 50, // editor contentEnd 1000
      editorScrollHeight: 1500,
      previewContentEnd: 2000,
      previewScrollHeight: 3000,
    });
    expect(mapPosition(snapshot, 500, 'editor')).toBeCloseTo(1000);
    expect(mapPosition(snapshot, 1000, 'editor')).toBeCloseTo(2000);
    expect(mapPosition(snapshot, 1250, 'editor')).toBeCloseTo(2500);
    expect(mapPosition(snapshot, 1000, 'preview')).toBeCloseTo(500);
    expect(mapPosition(snapshot, 2500, 'preview')).toBeCloseTo(1250);
  });

  it('clamps out-of-range input to the ends', () => {
    const snapshot = snapshotOf({ markers: [{ line: 11, top: 500 }] });
    expect(mapPosition(snapshot, -100, 'editor')).toBe(0);
    expect(mapPosition(snapshot, -100, 'preview')).toBe(0);
    expect(mapPosition(snapshot, 1e9, 'editor')).toBeCloseTo(
      snapshot.preview.scrollHeight,
    );
    expect(mapPosition(snapshot, 1e9, 'preview')).toBeCloseTo(
      snapshot.editor.scrollHeight,
    );
  });

  it('maps to the segment start when the source pane has zero scroll height', () => {
    const snapshot = snapshotOf({
      editorLineCount: 1,
      editorContentEnd: 0,
      editorScrollHeight: 0,
    });
    expect(mapPosition(snapshot, 0, 'editor')).toBe(0);
    expect(mapPosition(snapshot, 100, 'editor')).toBe(0);

    let prev = -Infinity;
    const end = snapshot.preview.scrollHeight;
    for (let p = 0; p <= end; p += end / 50) {
      const value = mapPosition(snapshot, p, 'preview');
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(prev);
      prev = value;
    }
  });

  it('is continuous and monotonic with many markers in both directions', () => {
    const markers = Array.from({ length: 200 }, (_, i) => ({
      line: 2 + i * 3,
      top: 10 + i * 9 + (i % 5) * 1.5,
    }));
    const snapshot = snapshotOf({
      markers,
      editorLineCount: 700,
      previewContentEnd: 2000,
    });
    for (const from of ['editor', 'preview'] as const) {
      expectContinuousAndMonotonic(snapshot, from);
    }
  });

  describe.each([350, 1000, 5000])('with %i markers', (markerCount) => {
    const editorLineCount = markerCount * 2 + 10;
    const markers = Array.from({ length: markerCount }, (_, i) => ({
      line: 2 + i * 2,
      top: 10 + i * 30,
    }));
    const previewContentEnd = markerCount * 30 + 100;
    // head + markers + content end + last point
    const pointCount = markerCount + 3;
    const callBound = Math.ceil(Math.log2(pointCount)) + 2;

    it.each([
      'editor',
      'preview',
    ] as const)('calls editorTopOfLine at most ⌈log2(points)⌉ + 2 times per mapping from %s', (from) => {
      const editorTopOfLine = vi.fn((line: number) => (line - 1) * LINE_HEIGHT);
      const snapshot = snapshotOf({
        markers,
        editorLineCount,
        previewContentEnd,
        editorTopOfLine,
      });
      const end = snapshot[from].scrollHeight;
      for (let i = 0; i <= 64; i++) {
        editorTopOfLine.mockClear();
        mapPosition(snapshot, (end * i) / 64, from);
        expect(editorTopOfLine.mock.calls.length).toBeLessThanOrEqual(
          callBound,
        );
      }
    });
  });
});
