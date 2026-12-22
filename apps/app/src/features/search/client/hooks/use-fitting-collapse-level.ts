import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useIsomorphicLayoutEffect, useResizeObserver } from 'usehooks-ts';

import { subscribeWebFontsLoaded } from './web-fonts-loaded';

export interface FittingCollapseLevel {
  /** Attach to the path's container (the single-line flex row) */
  readonly containerRef: RefObject<HTMLElement>;
  /** Attach to the element truncated per character (the page name in the modal); optional */
  readonly shrinkableRef: RefObject<HTMLElement>;
  readonly collapseLevel: number;
}

type ResizeAction = 'ignore' | 'recheckFromBase' | 'recheckFromCurrent';

// scrollWidth/clientWidth are rounded to integers, so content that exactly fits
// can read as 1px wider than its box; that must not count as overflowing.
const ROUNDING_TOLERANCE_PX = 1;

const isElementOverflowing = (element: HTMLElement | null): boolean =>
  element != null &&
  element.scrollWidth - element.clientWidth > ROUNDING_TOLERANCE_PX;

/**
 * Decides how a container width notification affects the collapse level,
 * compared with the width the current level was last fitted at.
 */
const resolveResizeAction = (
  fittedWidth: number | undefined,
  width: number,
): ResizeAction => {
  if (
    fittedWidth == null ||
    Math.abs(width - fittedWidth) <= ROUNDING_TOLERANCE_PX
  ) {
    return 'ignore';
  }
  return width > fittedWidth ? 'recheckFromBase' : 'recheckFromCurrent';
};

/**
 * Bounds found so far by a galloping search for the lowest level that fits
 * (research.md "収まる段階の探し方"). Bisection only runs between levels at or
 * above `start + 1`, which is always tried on its own first, because widths
 * strictly narrow only from level 1 upward (level 0 -> 1 may not narrow).
 */
type LevelSearch = {
  readonly start: number;
  /** Highest level tried that overflowed */
  readonly overflowing: number;
  /** Lowest level tried that fit; undefined while still galloping */
  readonly fitting?: number;
};

/**
 * Given the result of checking `level`, returns the next level to try, or
 * undefined when `level` is the one to settle on. With no `search`, `level`
 * is the start of a new one. After settling, the last bounds stay in `search`;
 * re-checking the same measurements settles on the same level, and every
 * re-check that can measure differently clears them (`restartFitting`).
 */
const advanceLevelSearch = (
  search: LevelSearch | undefined,
  level: number,
  overflows: boolean,
  maxLevel: number,
): Pick<FittingState, 'level' | 'search'> | undefined => {
  if (search == null && !overflows) return undefined;

  const start = search?.start ?? level;
  const overflowing = overflows ? level : (search?.overflowing ?? level);
  const fitting = overflows ? search?.fitting : level;

  if (fitting == null) {
    if (level >= maxLevel) return undefined;
    const distance = level === start ? 1 : 2 * (level - start);
    return {
      level: Math.min(start + distance, maxLevel),
      search: { start, overflowing },
    };
  }

  if (fitting - overflowing <= 1) {
    return fitting === level
      ? undefined
      : { level: fitting, search: undefined };
  }
  return {
    level: Math.floor((overflowing + fitting) / 2),
    search: { start, overflowing, fitting },
  };
};

type FittingState = {
  readonly level: number;
  readonly search: LevelSearch | undefined;
  readonly resetKey: string;
  // Bumped to force a re-render (and thus a re-check) without changing level
  readonly checkRequest: number;
};

// Every re-check starts a new search; stale bounds were measured at another width
const restartFitting = (prev: FittingState, level: number): FittingState => ({
  ...prev,
  level,
  search: undefined,
  checkRequest: prev.checkRequest + 1,
});

const initialState = (resetKey: string): FittingState => ({
  level: 0,
  search: undefined,
  resetKey,
  checkRequest: 0,
});

/**
 * Picks the smallest collapse level at which the rendered path fits in one line,
 * trying levels by a galloping search so that deep paths need only a few renders.
 *
 * - `resetKey` must change whenever the rendered content can change width
 *   (the path, its highlight markup) or `maxCollapseLevel` can change; the
 *   fitting then restarts from level 0.
 * - Assumes the container's width does not depend on its content; otherwise
 *   widening could not be detected and the path would stay collapsed. The
 *   shared row recipe (`TruncatedPathRow.module.scss`) provides this as long as the
 *   container is placed directly in a flex row or a block.
 */
export const useFittingCollapseLevel = (
  maxCollapseLevel: number,
  resetKey: string,
): FittingCollapseLevel => {
  const containerRef = useRef<HTMLElement>(null);
  const shrinkableRef = useRef<HTMLElement>(null);
  // Width the current level was fitted at. Recorded at fitting time (not from
  // the observer's first notification), so a change in between is not lost.
  const fittedWidthRef = useRef<number | undefined>(undefined);

  const [state, setState] = useState<FittingState>(() =>
    initialState(resetKey),
  );

  // Reset during render (not in an effect) so a stale level is never committed
  if (state.resetKey !== resetKey) {
    setState(initialState(resetKey));
  }

  const { level: collapseLevel, search } = state;

  // Runs after every commit, before paint, so intermediate levels are never shown
  useIsomorphicLayoutEffect(() => {
    const width = containerRef.current?.clientWidth;
    // This check only tells whether the current level overflows, not whether a
    // lower one would fit. If the container widened since the level was fitted
    // (e.g. between a narrowing notification and its commit), recording the new
    // width without re-fitting would hide the widening from later notifications.
    if (
      collapseLevel > 0 &&
      width != null &&
      resolveResizeAction(fittedWidthRef.current, width) === 'recheckFromBase'
    ) {
      fittedWidthRef.current = width;
      setState((prev) => restartFitting(prev, 0));
      return;
    }
    fittedWidthRef.current = width;
    const next = advanceLevelSearch(
      search,
      collapseLevel,
      isElementOverflowing(containerRef.current) ||
        isElementOverflowing(shrinkableRef.current),
      maxCollapseLevel,
    );
    if (next != null) {
      setState((prev) => ({ ...prev, ...next }));
    }
  });

  const onResize = useCallback(({ width }: { width?: number }) => {
    if (width == null) return;
    const action = resolveResizeAction(fittedWidthRef.current, width);
    if (action === 'ignore') return;
    fittedWidthRef.current = width;
    setState((prev) =>
      restartFitting(prev, action === 'recheckFromBase' ? 0 : prev.level),
    );
  }, []);

  useResizeObserver({ ref: containerRef, onResize });

  // A web font that finishes loading after fitting changes the text width but
  // not the container width, so no resize notification arrives. Re-fit from the
  // base form so it works whether the new font is wider or narrower.
  useEffect(
    () =>
      subscribeWebFontsLoaded(() => {
        setState((prev) => restartFitting(prev, 0));
      }),
    [],
  );

  return { containerRef, shrinkableRef, collapseLevel };
};
