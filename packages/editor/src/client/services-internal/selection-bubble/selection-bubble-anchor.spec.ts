import {
  type AnchorRect,
  computeAnchorRect,
} from './selection-bubble-anchor.js';

describe('computeAnchorRect', () => {
  it('centres the bubble on a zero-width caret rect', () => {
    const headRect: AnchorRect = { left: 100, right: 100, top: 20, bottom: 40 };

    const anchor = computeAnchorRect(headRect, 120);

    // CodeMirror (LTR) places the tooltip's left edge at `left`.
    expect(anchor.left + 120 / 2).toBeCloseTo(100);
  });

  it('centres the bubble on the middle of a non-zero-width head rect', () => {
    const headRect: AnchorRect = {
      left: 333.25,
      right: 334.25,
      top: 410,
      bottom: 428,
    };

    const anchor = computeAnchorRect(headRect, 57.5);

    expect(anchor.left + 57.5 / 2).toBeCloseTo(333.75);
  });

  it('keeps top and bottom unchanged', () => {
    const headRect: AnchorRect = { left: 10, right: 12, top: -50, bottom: -32 };

    const anchor = computeAnchorRect(headRect, 80);

    expect(anchor.top).toBe(-50);
    expect(anchor.bottom).toBe(-32);
  });

  it('uses the head horizontal centre as left when the bubble width is 0', () => {
    const headRect: AnchorRect = { left: 100, right: 104, top: 20, bottom: 40 };

    const anchor = computeAnchorRect(headRect, 0);

    expect(anchor.left).toBe(102);
    expect(anchor.left).toBeLessThanOrEqual(anchor.right);
  });

  it('keeps right at the head right edge so a head near the left edge is not treated as out of view', () => {
    const headRect: AnchorRect = { left: 5, right: 5, top: 20, bottom: 40 };

    const anchor = computeAnchorRect(headRect, 200);

    expect(anchor.right).toBe(5);
  });

  it('does not mutate the input rect', () => {
    const headRect: AnchorRect = { left: 100, right: 100, top: 20, bottom: 40 };

    computeAnchorRect(headRect, 80);

    expect(headRect).toEqual({ left: 100, right: 100, top: 20, bottom: 40 });
  });
});
