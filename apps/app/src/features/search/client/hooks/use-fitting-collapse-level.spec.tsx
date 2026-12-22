import { act, render, screen } from '@testing-library/react';

import {
  type FakeResizeObserverControl,
  installFakeResizeObserver,
  removeResizeObserver,
  stubElementWidths,
} from './layout-test-utils';
import { useFittingCollapseLevel } from './use-fitting-collapse-level';

const MAX_COLLAPSE_LEVEL = 10;
// Width the path content needs at each collapse level (level 0 = widest)
const CONTENT_WIDTHS: readonly number[] = [
  600, 550, 500, 450, 400, 350, 300, 250, 200, 150, 100,
];

type ProbeProps = {
  readonly maxCollapseLevel?: number;
  readonly resetKey?: string;
  readonly onRender?: (collapseLevel: number) => void;
};

const Probe = ({
  maxCollapseLevel = MAX_COLLAPSE_LEVEL,
  resetKey = '/a/b/c/d/leaf',
  onRender,
}: ProbeProps): JSX.Element => {
  const { containerRef, shrinkableRef, collapseLevel } =
    useFittingCollapseLevel(maxCollapseLevel, resetKey);
  onRender?.(collapseLevel);
  return (
    <span
      ref={containerRef}
      data-testid="container"
      data-collapse-level={collapseLevel}
    >
      <strong ref={shrinkableRef} data-testid="shrinkable">
        leaf
      </strong>
    </span>
  );
};

const renderedCollapseLevel = (): number =>
  Number(screen.getByTestId('container').dataset.collapseLevel);

describe('useFittingCollapseLevel', () => {
  // Layout model driven by the test: the container is given `availableWidth`
  // and needs contentWidths[level] for the level it currently renders.
  let availableWidth: number;
  let contentWidths: readonly number[];
  let shrinkableOverflows: boolean;
  let restoreWidths: () => void;

  beforeEach(() => {
    availableWidth = 1000;
    contentWidths = CONTENT_WIDTHS;
    shrinkableOverflows = false;
    restoreWidths = stubElementWidths((element) => {
      if (element.dataset.testid === 'container') {
        const level = Number(element.dataset.collapseLevel);
        return {
          scrollWidth: Math.max(contentWidths[level], availableWidth),
          clientWidth: availableWidth,
        };
      }
      if (element.dataset.testid === 'shrinkable') {
        return shrinkableOverflows
          ? { scrollWidth: 120, clientWidth: 80 }
          : { scrollWidth: 80, clientWidth: 80 };
      }
      return undefined;
    });
  });

  afterEach(() => {
    restoreWidths();
  });

  describe('initial fitting (page-path-truncation Requirement 1.1, 3.2)', () => {
    let resizeObserver: FakeResizeObserverControl;

    beforeEach(() => {
      resizeObserver = installFakeResizeObserver();
    });

    afterEach(() => {
      resizeObserver.restore();
    });

    it('stays at level 0 when the base form fits', () => {
      availableWidth = 700;
      render(<Probe />);
      expect(renderedCollapseLevel()).toBe(0);
    });

    it.each(
      Array.from({ length: MAX_COLLAPSE_LEVEL }, (_, index) => index + 1),
    )('settles on level %i when it is the lowest level that fits', (level) => {
      availableWidth = CONTENT_WIDTHS[level];
      render(<Probe />);
      expect(renderedCollapseLevel()).toBe(level);
    });

    it('stops at the maximum level even if it still overflows', () => {
      availableWidth = 50;
      render(<Probe />);
      expect(renderedCollapseLevel()).toBe(MAX_COLLAPSE_LEVEL);
    });

    it('respects a smaller maximum level', () => {
      availableWidth = 50;
      render(<Probe maxCollapseLevel={3} />);
      expect(renderedCollapseLevel()).toBe(3);
    });

    it('treats an overflowing shrinkable element as not fitting even if the container fits', () => {
      availableWidth = 700;
      shrinkableOverflows = true;
      render(<Probe />);
      expect(renderedCollapseLevel()).toBe(MAX_COLLAPSE_LEVEL);
    });

    it('does not collapse for a 1px overflow caused by width rounding', () => {
      // CONTENT_WIDTHS[0] is 600: scrollWidth 600 vs clientWidth 599
      availableWidth = 599;
      render(<Probe />);
      expect(renderedCollapseLevel()).toBe(0);
    });

    describe('when level 1 is wider than level 0', () => {
      // Folding a 1-character ancestor into an ellipsis can widen the path
      const WIDER_LEVEL_1_CONTENT_WIDTHS = [
        300, 310, 250, 240, 230, 220, 210, 200, 190, 180, 170,
      ];

      beforeEach(() => {
        contentWidths = WIDER_LEVEL_1_CONTENT_WIDTHS;
      });

      it('stays at level 0 when the base form fits though level 1 overflows', () => {
        availableWidth = 305;
        render(<Probe />);
        expect(renderedCollapseLevel()).toBe(0);
      });

      it('settles on the lowest fitting level above level 1', () => {
        availableWidth = 250;
        render(<Probe />);
        expect(renderedCollapseLevel()).toBe(2);
      });

      it('returns to level 0 when the container widens enough for the base form only', () => {
        availableWidth = 250;
        render(<Probe />);
        act(() => {
          resizeObserver.notifyResize(screen.getByTestId('container'), 250);
        });
        expect(renderedCollapseLevel()).toBe(2);

        availableWidth = 305;
        act(() => {
          resizeObserver.notifyResize(screen.getByTestId('container'), 305);
        });
        expect(renderedCollapseLevel()).toBe(0);
      });
    });

    it('re-fits from level 0 when the path changes (page-path-truncation Requirement 1.1, 3.2)', () => {
      availableWidth = 330;
      const { rerender } = render(<Probe resetKey="/a/b/c/d/leaf" />);
      expect(renderedCollapseLevel()).toBe(6);

      // The new path fits in its base form
      availableWidth = 700;
      rerender(<Probe resetKey="/x/leaf" />);
      expect(renderedCollapseLevel()).toBe(0);
    });

    it('settles on the lowest fitting level of the new path when the path changes', () => {
      availableWidth = 700;
      const { rerender } = render(<Probe resetKey="/a/b/c/d/leaf" />);
      expect(renderedCollapseLevel()).toBe(0);

      availableWidth = 420;
      rerender(<Probe resetKey="/x/leaf" />);
      expect(renderedCollapseLevel()).toBe(4);
    });
  });

  // MAX_PAGE_DEPTH allows up to 128 ancestors, hence up to 128 levels
  describe('a path with up to 128 collapse levels (page-path-truncation Requirement 3.2)', () => {
    const DEEP_MAX_COLLAPSE_LEVEL = 128;
    const deepContentWidths = Array.from(
      { length: DEEP_MAX_COLLAPSE_LEVEL + 1 },
      (_, level) => 2000 - 10 * level,
    );
    let resizeObserver: FakeResizeObserverControl;

    beforeEach(() => {
      resizeObserver = installFakeResizeObserver();
      contentWidths = deepContentWidths;
    });

    afterEach(() => {
      resizeObserver.restore();
    });

    it.each([
      1, 2, 3, 64, 65, 100, 127, 128,
    ])('settles on level %i when it is the lowest level that fits', (level) => {
      availableWidth = deepContentWidths[level];
      render(<Probe maxCollapseLevel={DEEP_MAX_COLLAPSE_LEVEL} />);
      expect(renderedCollapseLevel()).toBe(level);
    });

    it('stops at the maximum level when no level fits', () => {
      availableWidth = 50;
      render(<Probe maxCollapseLevel={DEEP_MAX_COLLAPSE_LEVEL} />);
      expect(renderedCollapseLevel()).toBe(DEEP_MAX_COLLAPSE_LEVEL);
    });
  });

  describe('container width changes (page-path-truncation Requirement 1.1, 3.2, 3.7)', () => {
    let resizeObserver: FakeResizeObserverControl;

    beforeEach(() => {
      resizeObserver = installFakeResizeObserver();
    });

    afterEach(() => {
      resizeObserver.restore();
    });

    const notifyWidth = (width: number): void => {
      act(() => {
        resizeObserver.notifyResize(screen.getByTestId('container'), width);
      });
    };

    it('ignores a notification that reports the width the path was fitted at', () => {
      const renderedLevels: number[] = [];
      availableWidth = 420;
      render(<Probe onRender={(level) => renderedLevels.push(level)} />);
      expect(renderedCollapseLevel()).toBe(4);

      renderedLevels.length = 0;
      notifyWidth(420);
      expect(renderedCollapseLevel()).toBe(4);
      expect(renderedLevels).toEqual([]);
    });

    it('re-fits from level 0 when the width grew before the first notification arrived', () => {
      availableWidth = 420;
      render(<Probe />);
      expect(renderedCollapseLevel()).toBe(4);

      // The observer starts after the fitting; the container has widened meanwhile
      availableWidth = 1000;
      notifyWidth(1000);
      expect(renderedCollapseLevel()).toBe(0);
    });

    it('re-checks from level 0 when the container widens', () => {
      availableWidth = 150;
      render(<Probe />);
      notifyWidth(150);
      expect(renderedCollapseLevel()).toBe(9);

      availableWidth = 330;
      notifyWidth(330);
      expect(renderedCollapseLevel()).toBe(6);

      availableWidth = 420;
      notifyWidth(420);
      expect(renderedCollapseLevel()).toBe(4);

      availableWidth = 700;
      notifyWidth(700);
      expect(renderedCollapseLevel()).toBe(0);
    });

    it('re-checks from the current level when the container narrows', () => {
      const renderedLevels: number[] = [];
      availableWidth = 700;
      render(<Probe onRender={(level) => renderedLevels.push(level)} />);
      notifyWidth(700);
      expect(renderedCollapseLevel()).toBe(0);

      availableWidth = 420;
      notifyWidth(420);
      expect(renderedCollapseLevel()).toBe(4);

      renderedLevels.length = 0;
      availableWidth = 330;
      notifyWidth(330);
      expect(renderedCollapseLevel()).toBe(6);
      // Narrowing must not restart below the current level
      expect(Math.min(...renderedLevels)).toBe(4);
    });

    it('re-checks from level 0 when the container widened before a narrowing re-check was committed', () => {
      availableWidth = 150;
      render(<Probe />);
      notifyWidth(150);
      expect(renderedCollapseLevel()).toBe(9);

      // The observer reports a narrowing, but the container is already wider by the time it is committed
      availableWidth = 1000;
      notifyWidth(140);
      notifyWidth(1000);
      expect(renderedCollapseLevel()).toBe(0);
    });

    it('settles on the lowest fitting level when the container widened before a narrowing re-check was committed', () => {
      availableWidth = 150;
      render(<Probe />);
      notifyWidth(150);
      expect(renderedCollapseLevel()).toBe(9);

      availableWidth = 420;
      notifyWidth(140);
      notifyWidth(420);
      expect(renderedCollapseLevel()).toBe(4);
    });
  });

  // Web fonts change text width without resizing the container, so no
  // ResizeObserver notification arrives; the font set's loading event must
  // trigger the re-fit instead.
  describe('web fonts finishing to load after fitting (page-path-truncation Requirement 1.1, 3.2)', () => {
    let fonts: EventTarget;
    let originalFonts: PropertyDescriptor | undefined;

    beforeEach(() => {
      originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
      fonts = new EventTarget();
      Object.defineProperty(document, 'fonts', {
        configurable: true,
        value: fonts,
      });
    });

    afterEach(() => {
      if (originalFonts != null) {
        Object.defineProperty(document, 'fonts', originalFonts);
      } else {
        Reflect.deleteProperty(document, 'fonts');
      }
    });

    const finishFontLoading = (): void => {
      act(() => {
        fonts.dispatchEvent(new Event('loadingdone'));
      });
    };

    it('re-fits from level 0 when a narrower font makes the base form fit', () => {
      availableWidth = 420;
      render(<Probe />);
      expect(renderedCollapseLevel()).toBe(4);

      contentWidths = CONTENT_WIDTHS.map((width) => width * 0.6);
      finishFontLoading();
      expect(renderedCollapseLevel()).toBe(0);
    });

    it('re-fits to the lowest fitting level when a narrower font makes a lower level fit', () => {
      availableWidth = 330;
      render(<Probe />);
      expect(renderedCollapseLevel()).toBe(6);

      contentWidths = CONTENT_WIDTHS.map((width) => width - 100);
      finishFontLoading();
      expect(renderedCollapseLevel()).toBe(4);
    });

    it('collapses further to the lowest fitting level when a wider font makes the current level overflow', () => {
      availableWidth = 420;
      render(<Probe />);
      expect(renderedCollapseLevel()).toBe(4);

      contentWidths = CONTENT_WIDTHS.map((width) => width + 100);
      finishFontLoading();
      expect(renderedCollapseLevel()).toBe(6);
    });
  });

  describe('without ResizeObserver', () => {
    let restoreResizeObserver: () => void;

    beforeEach(() => {
      restoreResizeObserver = removeResizeObserver();
    });

    afterEach(() => {
      restoreResizeObserver();
    });

    it('still performs the initial fitting without throwing', () => {
      expect(globalThis.ResizeObserver).toBeUndefined();
      availableWidth = 330;
      render(<Probe />);
      expect(renderedCollapseLevel()).toBe(6);
    });
  });
});
