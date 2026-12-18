import { DevidedPagePath } from '@growi/core/dist/models';
import { normalizePath } from '@growi/core/dist/utils/path-utils';

/**
 * A single rendered unit of a truncated page path.
 * - `segment`: an ancestor or the page name (bold when `isPageName`).
 * - `ellipsis`: the collapsed range of intermediate ancestors.
 */
export type PagePathPart =
  | {
      readonly type: 'segment';
      readonly text: string;
      readonly isPageName: boolean;
    }
  | { readonly type: 'ellipsis' };

/**
 * A page path split once into what every collapse level is built from, so the
 * maximum level and the parts for each level come from a single parse.
 */
export interface ParsedPagePath {
  /** The path as given (not normalized), e.g. for aligning highlight markup. */
  readonly path: string;
  /** true when the path is the root ('/' or ''). */
  readonly isRoot: boolean;
  /** Normalized full path, used for the hover tooltip. */
  readonly fullPath: string;
  /**
   * All ancestor segments, root first, split with trailing-date bundling
   * (`DevidedPagePath.former`), so callers can walk them without re-parsing.
   */
  readonly ancestors: readonly string[];
  readonly pageName: string;
  /** Ancestor indexes in the order they are folded; level k folds the first k. */
  readonly foldOrder: readonly number[];
  /** Highest collapse level this path accepts: `foldOrder.length`. */
  readonly maxCollapseLevel: number;
}

export interface TruncatedPagePath {
  /** true when the path is the root ('/' or ''). */
  readonly isRoot: boolean;
  /** Ordered parts rendered with '/' separators. Empty when `isRoot`. */
  readonly parts: readonly PagePathPart[];
  /** Normalized full path, used for the hover tooltip. */
  readonly fullPath: string;
}

const toSegment = (text: string, isPageName: boolean): PagePathPart => ({
  type: 'segment',
  text,
  isPageName,
});

const ELLIPSIS: PagePathPart = { type: 'ellipsis' };

const range = (from: number, to: number): number[] =>
  Array.from({ length: Math.max(to - from, 0) }, (_, i) => from + i);

// Fold order: middle (3rd ancestor toward the parent, one at a time) -> the
// parent's parent -> 2nd -> 1st -> parent. Candidates that do not exist or were
// already listed (paths with <= 3 ancestors) are dropped, so no position repeats.
// Every prefix folds one contiguous range, which keeps it to a single ellipsis
// (see research.md, fold-order Decision).
const toFoldOrder = (ancestorCount: number): number[] => {
  const candidates = [
    ...range(2, ancestorCount - 2),
    ancestorCount - 2,
    1,
    0,
    ancestorCount - 1,
  ];
  return candidates.filter(
    (index, i) =>
      index >= 0 && index < ancestorCount && candidates.indexOf(index) === i,
  );
};

// Non-integer or out-of-range input (NaN, 0.5, -1, > max) must land on a whole
// level within [0, maxCollapseLevel].
const clampLevel = (level: number, max: number): number => {
  const whole = Number.isFinite(level) ? Math.trunc(level) : 0;
  return Math.min(Math.max(whole, 0), max);
};

const toAncestorParts = (
  parsed: ParsedPagePath,
  level: number,
): PagePathPart[] => {
  const folded = new Set(parsed.foldOrder.slice(0, level));
  return parsed.ancestors.reduce<PagePathPart[]>((parts, text, index) => {
    if (!folded.has(index)) {
      parts.push(toSegment(text, false));
    } else if (parts[parts.length - 1] !== ELLIPSIS) {
      parts.push(ELLIPSIS);
    }
    return parts;
  }, []);
};

/**
 * Split a plain page path into its ancestors and page name and decide how far
 * it can be collapsed. The base form (level 0) shows every ancestor; the fold
 * order decides which ancestors become the ellipsis as the level rises.
 *
 * Page-name determination (including trailing-date bundling) follows the current
 * behavior by delegating to `DevidedPagePath` with `evalDatePath` enabled.
 *
 * Pure function: no React, no side effects, no DOM/network access.
 */
export const parsePagePath = (path: string): ParsedPagePath => {
  // `evalDatePath` (third arg) reproduces the current page-name rule (trailing date bundling).
  const devided = new DevidedPagePath(path, false, true);

  if (devided.isRoot) {
    return {
      path,
      isRoot: true,
      fullPath: '/',
      ancestors: [],
      pageName: '',
      foldOrder: [],
      maxCollapseLevel: 0,
    };
  }

  const ancestors = normalizePath(devided.former)
    .split('/')
    .filter((segment) => segment.length > 0);
  const foldOrder = toFoldOrder(ancestors.length);

  return {
    path,
    isRoot: false,
    fullPath: normalizePath(path),
    ancestors,
    pageName: devided.latter,
    foldOrder,
    maxCollapseLevel: foldOrder.length,
  };
};

/**
 * Build the ordered display parts of a parsed page path for one collapse level,
 * plus the normalized full path for tooltips.
 *
 * `collapseLevel` (default 0 = base form, every ancestor shown) folds the first
 * `collapseLevel` positions of `foldOrder` into one ellipsis. It is clamped into
 * `0..maxCollapseLevel`.
 *
 * Pure function: no React, no side effects, no DOM/network access.
 */
export const formatTruncatedPagePath = (
  parsed: ParsedPagePath,
  collapseLevel = 0,
): TruncatedPagePath => {
  const { isRoot, fullPath, maxCollapseLevel } = parsed;
  if (isRoot) {
    return { isRoot, parts: [], fullPath };
  }
  const level = clampLevel(collapseLevel, maxCollapseLevel);
  return {
    isRoot,
    parts: [
      ...toAncestorParts(parsed, level),
      toSegment(parsed.pageName, true),
    ],
    fullPath,
  };
};
