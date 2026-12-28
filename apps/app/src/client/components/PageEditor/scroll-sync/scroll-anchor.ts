import type { ScrollMetrics } from './types';

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

// R: scrollable amount (including scroll-past-end padding), H: viewport height.
const scrollableRange = (metrics: ScrollMetrics): number =>
  Math.max(0, metrics.scrollHeight - metrics.viewportHeight);

/**
 * Scroll coordinate of the reference line: s + r * H, where the ratio r moves
 * from 0 at the top to 0.5 in the middle to 1 at the bottom.
 */
export const anchorPosition = (metrics: ScrollMetrics): number => {
  const H = metrics.viewportHeight;
  const R = scrollableRange(metrics);
  if (R <= 0) {
    return 0;
  }
  const s = clamp(metrics.scrollTop, 0, R);

  let r: number;
  if (R <= H) {
    r = s / R;
  } else if (s < H / 2) {
    r = s / H;
  } else if (s > R - H / 2) {
    r = 1 - (R - s) / H;
  } else {
    r = 0.5;
  }
  return s + r * H;
};

/** Inverse of anchorPosition for the given pane: the scrollTop in [0, R] that puts the reference line at `anchor`. */
export const scrollTopForAnchor = (
  anchor: number,
  metrics: ScrollMetrics,
): number => {
  const H = metrics.viewportHeight;
  const R = scrollableRange(metrics);
  if (R <= 0) {
    return 0;
  }
  const y = clamp(anchor, 0, R + H);

  if (R <= H) {
    return (y * R) / (R + H);
  }
  if (y < H) {
    return y / 2;
  }
  if (y > R) {
    return (y - H + R) / 2;
  }
  return y - H / 2;
};
