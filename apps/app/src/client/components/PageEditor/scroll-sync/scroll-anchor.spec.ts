import { anchorPosition, scrollTopForAnchor } from './scroll-anchor';
import type { ScrollMetrics } from './types';

const H = 100;

// R = scrollHeight - viewportHeight
const metricsOf = (scrollTop: number, R: number): ScrollMetrics => ({
  scrollTop,
  viewportHeight: H,
  contentEnd: R + H,
  scrollHeight: R + H,
});

describe('anchorPosition', () => {
  it('is 0 at the top and scrollHeight at the bottom', () => {
    const R = 1000;
    expect(anchorPosition(metricsOf(0, R))).toBe(0);
    expect(anchorPosition(metricsOf(R, R))).toBe(R + H);
  });

  it('clamps scrollTop beyond the range to the ends', () => {
    const R = 1000;
    expect(anchorPosition(metricsOf(-50, R))).toBe(0);
    expect(anchorPosition(metricsOf(R + 50, R))).toBe(R + H);
  });

  it('is s + H/2 in the middle', () => {
    const R = 1000;
    expect(anchorPosition(metricsOf(H / 2, R))).toBe(H / 2 + H / 2);
    expect(anchorPosition(metricsOf(400, R))).toBe(450);
    expect(anchorPosition(metricsOf(R - H / 2, R))).toBe(R - H / 2 + H / 2);
  });

  it('moves the reference ratio from 0 at the top edge (R > H)', () => {
    const R = 1000;
    const s = H / 4;
    expect(anchorPosition(metricsOf(s, R))).toBeCloseTo(s + 0.25 * H);
  });

  it('moves the reference ratio to 1 at the bottom edge (R > H)', () => {
    const R = 1000;
    const s = R - H / 4;
    expect(anchorPosition(metricsOf(s, R))).toBeCloseTo(s + 0.75 * H);
  });

  it('is continuous around s = H/2 and s = R - H/2', () => {
    const R = 1000;
    const eps = 1e-6;
    for (const boundary of [H / 2, R - H / 2]) {
      const before = anchorPosition(metricsOf(boundary - eps, R));
      const at = anchorPosition(metricsOf(boundary, R));
      const after = anchorPosition(metricsOf(boundary + eps, R));
      expect(Math.abs(at - before)).toBeLessThan(1e-4);
      expect(Math.abs(after - at)).toBeLessThan(1e-4);
    }
  });

  it('is monotonically non-decreasing in scrollTop', () => {
    for (const R of [30, H, 250, 1000]) {
      let prev = -Infinity;
      for (let s = 0; s <= R; s += R / 200) {
        const a = anchorPosition(metricsOf(s, R));
        expect(a).toBeGreaterThanOrEqual(prev);
        prev = a;
      }
    }
  });

  describe('when R <= H (short document)', () => {
    it('uses ratio s / R', () => {
      const R = 60;
      const s = 15;
      expect(anchorPosition(metricsOf(s, R))).toBeCloseTo(s + (s / R) * H);
    });

    it('is 0 at the top and scrollHeight at the bottom', () => {
      const R = 60;
      expect(anchorPosition(metricsOf(0, R))).toBe(0);
      expect(anchorPosition(metricsOf(R, R))).toBeCloseTo(R + H);
    });

    it('agrees with the long-document formula at R = H', () => {
      const R = H;
      const eps = 1e-6;
      for (const s of [0, 10, H / 2, 70, R]) {
        const inside = anchorPosition(metricsOf(s, R));
        const longDoc = anchorPosition(metricsOf(s, R + eps));
        expect(Math.abs(inside - longDoc)).toBeLessThan(1e-3);
      }
    });
  });

  it('is 0 when there is nothing to scroll (R <= 0)', () => {
    expect(
      anchorPosition({
        scrollTop: 0,
        viewportHeight: H,
        contentEnd: 80,
        scrollHeight: 80,
      }),
    ).toBe(0);
    expect(anchorPosition(metricsOf(0, 0))).toBe(0);
  });
});

describe('scrollTopForAnchor', () => {
  it('returns scrollTop for the anchor of that scrollTop (round trip)', () => {
    for (const R of [30, 60, H, 150, 250, 1000]) {
      for (let i = 0; i <= 100; i++) {
        const s = (R * i) / 100;
        const m = metricsOf(s, R);
        expect(scrollTopForAnchor(anchorPosition(m), m)).toBeCloseTo(s, 6);
      }
    }
  });

  it('stays within [0, R] for any anchor, including out-of-range ones', () => {
    for (const R of [30, H, 250, 1000]) {
      const m = metricsOf(0, R);
      for (const anchor of [-500, -1, 0, 1, H / 2, R, R + H, R + H + 1, 1e6]) {
        const result = scrollTopForAnchor(anchor, m);
        expect(result).toBeGreaterThanOrEqual(0);
        expect(result).toBeLessThanOrEqual(R);
      }
    }
  });

  it('maps the ends of the anchor range to the ends of the scroll range', () => {
    const R = 1000;
    const m = metricsOf(0, R);
    expect(scrollTopForAnchor(0, m)).toBe(0);
    expect(scrollTopForAnchor(R + H, m)).toBe(R);
  });

  it('returns 0 when there is nothing to scroll (R <= 0)', () => {
    const noScroll: ScrollMetrics = {
      scrollTop: 0,
      viewportHeight: H,
      contentEnd: 80,
      scrollHeight: 80,
    };
    expect(scrollTopForAnchor(40, noScroll)).toBe(0);
    expect(scrollTopForAnchor(1000, noScroll)).toBe(0);
    expect(scrollTopForAnchor(40, metricsOf(0, 0))).toBe(0);
  });
});
