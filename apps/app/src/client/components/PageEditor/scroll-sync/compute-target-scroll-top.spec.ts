import { computeTargetScrollTop } from './compute-target-scroll-top';
import type { ScrollSide, ScrollSyncSnapshot } from './types';

const LINE_HEIGHT = 20;
const VIEWPORT = 100;

// Editor: 50 lines (content end 1000) + 500 of padding. Preview: content end 2000 + 1000 of padding.
const snapshotOf = (
  scrollTops: { editor?: number; preview?: number } = {},
  overrides: { previewScrollHeight?: number } = {},
): ScrollSyncSnapshot => ({
  editor: {
    scrollTop: scrollTops.editor ?? 0,
    viewportHeight: VIEWPORT,
    contentEnd: 1000,
    scrollHeight: 1500,
  },
  preview: {
    scrollTop: scrollTops.preview ?? 0,
    viewportHeight: VIEWPORT,
    contentEnd: 2000,
    scrollHeight: overrides.previewScrollHeight ?? 3000,
  },
  markers: [
    { line: 11, top: 1000 },
    { line: 31, top: 1200 },
  ],
  editorLineCount: 50,
  editorTopOfLine: (line) => (line - 1) * LINE_HEIGHT,
});

describe('computeTargetScrollTop', () => {
  describe('in the middle of the document', () => {
    it('puts the editor content at the viewport center at the preview viewport center', () => {
      // Editor line 11 starts at 200; with scrollTop 150 it sits at the viewport center.
      // Its preview marker is at 1000, so the preview center must be at 1000.
      const result = computeTargetScrollTop(
        snapshotOf({ editor: 150 }),
        'editor',
      );
      expect(result + VIEWPORT / 2).toBe(1000);
    });

    it('puts the preview content at the viewport center at the editor viewport center', () => {
      const result = computeTargetScrollTop(
        snapshotOf({ preview: 950 }),
        'preview',
      );
      expect(result + VIEWPORT / 2).toBe(200);
    });
  });

  describe.each<ScrollSide>([
    'editor',
    'preview',
  ])('source is the %s', (source) => {
    const target: ScrollSide = source === 'editor' ? 'preview' : 'editor';
    const rangeOf = { editor: 1400, preview: 2900 };

    it('maps the source top to the target top', () => {
      expect(computeTargetScrollTop(snapshotOf(), source)).toBe(0);
    });

    it('maps the source bottom to the target bottom', () => {
      const snapshot = snapshotOf({ [source]: rangeOf[source] });
      expect(computeTargetScrollTop(snapshot, source)).toBe(rangeOf[target]);
    });

    it('never decreases as the source scrolls down', () => {
      let previous = -Infinity;
      for (let s = 0; s <= rangeOf[source]; s += 7) {
        const result = computeTargetScrollTop(
          snapshotOf({ [source]: s }),
          source,
        );
        expect(result).toBeGreaterThanOrEqual(previous);
        previous = result;
      }
    });
  });

  it('returns 0 when the target cannot scroll', () => {
    const snapshot = snapshotOf({ editor: 700 }, { previewScrollHeight: 80 });
    expect(computeTargetScrollTop(snapshot, 'editor')).toBe(0);
  });
});
