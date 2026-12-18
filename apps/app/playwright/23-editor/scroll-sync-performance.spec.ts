import { expect, type Page, type TestInfo, test } from '@playwright/test';

import {
  type CreatedPage,
  createPage,
  deletePagesCompletely,
} from '../utils/api';

/*
 * Measures the time of one editor <-> preview scroll sync in a real browser
 * (design.md "Performance Tests", research.md Decision on the performance
 * criteria). Only DOM events, page operations and counts of DOM calls are used,
 * so the same test runs against any scroll sync implementation.
 *
 * Timing runs are meant to be done one at a time, with the time criteria
 * asserted only when SCROLL_SYNC_TIMING_CHECKS=1:
 *   SCROLL_SYNC_TIMING_CHECKS=1 SCROLL_SYNC_CPU_THROTTLE=4 pnpm playwright test \
 *     23-editor/scroll-sync-performance --project=chromium --workers=1 \
 *     --grep "about (350|1000) blocks|compare the medians" --reporter=json
 * (the unthrottled run, without SCROLL_SYNC_CPU_THROTTLE, needs no --grep).
 * Each size has three tests (preview scroll, editor scroll, after a preview
 * change), each on its own page, so that none comes near the time limit.
 * Each test reports its values as one "scroll-sync-performance" annotation
 * with blocks, markers, cpuThrottleRate, scenario and that scenario's
 * summary. markerGetClientRectsCalls counts the calls during one scroll
 * direction's samples.
 * A sync deferred to a later frame is timed from the end of the last marker
 * getClientRects call in that frame, so it includes the rest of a re-read.
 * markerReadOutsideSyncMedianMs sums getClientRects calls only, not the whole
 * re-read.
 */

const BLOCK_COUNTS = [350, 1_000, 5_000] as const;
const SCROLL_SAMPLES_PER_DIRECTION = 100;
const EDIT_SAMPLES = 20;
// Longer than PageEditor's 25ms throttle, so each measured call runs at once
// and the trailing call caused by the native scroll event has finished.
const SAMPLE_GAP_MS = 60;
const STEP_PX = 40;
const CPU_THROTTLE_RATE = Number(process.env.SCROLL_SYNC_CPU_THROTTLE ?? '1');
// Under throttling, re-rendering 5,000 blocks per typed character exceeds the
// test time limit, so that size is measured unthrottled only.
const MAX_THROTTLED_BLOCKS = 1_000;

type Scenario = 'preview-scroll' | 'editor-scroll' | 'after-preview-change';

type MedianRecord = {
  blocks: number;
  cpuThrottleRate: number;
  scenario: Scenario;
  medianMs: number;
};

// The implementation before the rewrite, measured with this spec
// (research.md 「現行の実装の計測」).
const CURRENT_MEDIANS: readonly MedianRecord[] = [
  {
    blocks: 350,
    cpuThrottleRate: 1,
    scenario: 'preview-scroll',
    medianMs: 0.3,
  },
  { blocks: 350, cpuThrottleRate: 1, scenario: 'editor-scroll', medianMs: 0.4 },
  {
    blocks: 350,
    cpuThrottleRate: 1,
    scenario: 'after-preview-change',
    medianMs: 0.2,
  },
  {
    blocks: 1_000,
    cpuThrottleRate: 1,
    scenario: 'preview-scroll',
    medianMs: 0.4,
  },
  {
    blocks: 1_000,
    cpuThrottleRate: 1,
    scenario: 'editor-scroll',
    medianMs: 0.5,
  },
  {
    blocks: 1_000,
    cpuThrottleRate: 1,
    scenario: 'after-preview-change',
    medianMs: 0.4,
  },
  {
    blocks: 5_000,
    cpuThrottleRate: 1,
    scenario: 'preview-scroll',
    medianMs: 1.6,
  },
  {
    blocks: 5_000,
    cpuThrottleRate: 1,
    scenario: 'editor-scroll',
    medianMs: 1.6,
  },
  {
    blocks: 5_000,
    cpuThrottleRate: 1,
    scenario: 'after-preview-change',
    medianMs: 2.8,
  },
  {
    blocks: 350,
    cpuThrottleRate: 4,
    scenario: 'preview-scroll',
    medianMs: 0.9,
  },
  { blocks: 350, cpuThrottleRate: 4, scenario: 'editor-scroll', medianMs: 1.4 },
  {
    blocks: 350,
    cpuThrottleRate: 4,
    scenario: 'after-preview-change',
    medianMs: 1.1,
  },
  {
    blocks: 1_000,
    cpuThrottleRate: 4,
    scenario: 'preview-scroll',
    medianMs: 1.8,
  },
  {
    blocks: 1_000,
    cpuThrottleRate: 4,
    scenario: 'editor-scroll',
    medianMs: 2.0,
  },
  {
    blocks: 1_000,
    cpuThrottleRate: 4,
    scenario: 'after-preview-change',
    medianMs: 1.9,
  },
];

// Criteria from research.md Decision on the performance criteria.
// Time criteria fail only on a deliberate measurement run; elsewhere (CI) they
// are recorded, as the Decision sets no absolute-time gate in CI.
const TIMING_CHECKS = process.env.SCROLL_SYNC_TIMING_CHECKS === '1';
const MAX_RATIO_TO_SMALLEST = 2;
// Why 0.5ms: research.md Decision 「性能の基準と、目印の位置の使い回し」.
const MAX_DIFF_TO_SMALLEST_MS = 0.5;
const MAX_RATIO_TO_CURRENT = 2;
const SMALL_CURRENT_MS = 0.5;
const MAX_MS_WHEN_CURRENT_IS_SMALL = 1;

// The preview counts as settled after this long without a DOM change.
const PREVIEW_QUIET_MS = 1_000;
const PREVIEW_SETTLE_TIMEOUT_MS = 30_000;

const IMAGE_URL = '/images/file-not-found.png';
const BLOCKS_PER_UNIT = 6;

const EDITOR_SCROLLER = '.cm-scroller';
const PREVIEW_SCROLLER = '.page-editor-preview-container';
const PREVIEW_BODY = '[data-testid="page-editor-preview-body"]';

type Direction = 'editor' | 'preview';

type SyncSample = {
  synced: boolean;
  ms: number;
  deferred: boolean;
  markerReadMsOutsideSync: number;
};

type ScrollSyncProbe = {
  countingMarkerReads: boolean;
  markerReadCount: number;
  markerReadMs: number;
  lastMarkerReadEnd: number;
  rafCallbackStart: number | null;
  watchedTarget: Element | null;
  watchedWrite: { at: number; rafCallbackStart: number | null } | null;
  measureSync: (direction: Direction, sourceTop: number) => Promise<SyncSample>;
  scrollSamples: (
    direction: Direction,
    count: number,
    gapMs: number,
    stepPx: number,
  ) => Promise<{ samples: SyncSample[]; unsynced: number }>;
  armSyncAfterPreviewChange: (sourceTop: number) => void;
  pendingSyncAfterPreviewChange: Promise<SyncSample> | null;
};

declare global {
  interface Window {
    scrollSyncProbe: ScrollSyncProbe;
  }
}

const installProbe = (selectors: {
  editor: string;
  preview: string;
  previewBody: string;
}): void => {
  const nextFrame = (): Promise<void> =>
    new Promise((resolve) => requestAnimationFrame(() => resolve()));
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const panes = (direction: Direction): [HTMLElement, HTMLElement] => {
    const editor = document.querySelector<HTMLElement>(selectors.editor);
    const preview = document.querySelector<HTMLElement>(selectors.preview);
    if (editor == null || preview == null) {
      throw new Error('scroll panes are not rendered');
    }
    return direction === 'editor' ? [editor, preview] : [preview, editor];
  };

  // Read through a function: the write is recorded by the scrollTop setter,
  // which control-flow narrowing cannot see.
  const readWatchedWrite = (): ScrollSyncProbe['watchedWrite'] =>
    window.scrollSyncProbe.watchedWrite;

  const probe: ScrollSyncProbe = {
    countingMarkerReads: false,
    markerReadCount: 0,
    markerReadMs: 0,
    lastMarkerReadEnd: Number.NEGATIVE_INFINITY,
    rafCallbackStart: null,
    watchedTarget: null,
    watchedWrite: null,

    async measureSync(direction, sourceTop) {
      const [source, target] = panes(direction);
      const before = target.scrollTop;
      probe.watchedTarget = target;
      probe.watchedWrite = null;
      if (direction === 'preview') {
        source.dispatchEvent(
          new WheelEvent('wheel', { bubbles: true, deltaY: 1 }),
        );
      }
      const markerReadMsBefore = probe.markerReadMs;

      const start = performance.now();
      source.scrollTop = sourceTop;
      source.dispatchEvent(new Event('scroll'));
      const ms = performance.now() - start;

      const markerReadMsInSync = probe.markerReadMs - markerReadMsBefore;
      if (target.scrollTop !== before) {
        probe.watchedTarget = null;
        return {
          synced: true,
          ms,
          deferred: false,
          markerReadMsOutsideSync: 0,
        };
      }

      // A sync deferred to a later frame: add the work of the frame in which
      // the target was written, from the later of the frame callback start and
      // the end of any marker re-read in it. A write outside a frame callback
      // (e.g. a throttle's trailing call) is not this sync.
      for (let frame = 0; frame < 3; frame++) {
        await nextFrame();
        const write = readWatchedWrite();
        if (target.scrollTop !== before && write?.rafCallbackStart != null) {
          probe.watchedTarget = null;
          const base = Math.max(
            write.rafCallbackStart,
            probe.lastMarkerReadEnd,
          );
          return {
            synced: true,
            ms: ms + write.at - base,
            deferred: true,
            markerReadMsOutsideSync:
              probe.markerReadMs - markerReadMsBefore - markerReadMsInSync,
          };
        }
      }
      probe.watchedTarget = null;
      return {
        synced: false,
        ms,
        deferred: false,
        markerReadMsOutsideSync: 0,
      };
    },

    async scrollSamples(direction, count, gapMs, stepPx) {
      const [source] = panes(direction);
      const range = source.scrollHeight - source.clientHeight;
      const samples: SyncSample[] = [];
      let unsynced = 0;
      // Positions run from 10% to 90% of the scrollable range. Each sample
      // first jumps there untimed and lets the panes settle, then times a
      // fixed small step, so a large jump's editor re-render (CodeMirror
      // renders only near the viewport) stays out of the timed window. An
      // unsynced attempt (swallowed by an implementation's echo guard) redoes
      // the same position.
      for (let i = 0; samples.length < count && i < count * 4; i++) {
        const start = Math.round(
          range * (0.1 + (0.8 * samples.length) / count),
        );
        if (direction === 'preview') {
          source.dispatchEvent(
            new WheelEvent('wheel', { bubbles: true, deltaY: 1 }),
          );
        }
        // The native scroll event alone drives the jump: an extra synthetic
        // one would call the throttled handler twice and leave a trailing
        // call that can swallow the timed step.
        source.scrollTop = start;
        await nextFrame();
        await nextFrame();
        await sleep(gapMs);

        const sample = await probe.measureSync(direction, start + stepPx);
        if (sample.synced) {
          samples.push(sample);
        } else {
          unsynced++;
        }
      }
      return { samples, unsynced };
    },

    armSyncAfterPreviewChange(sourceTop) {
      const body = document.querySelector(selectors.previewBody);
      if (body == null) {
        throw new Error('preview body is not rendered');
      }
      probe.pendingSyncAfterPreviewChange = new Promise((resolve, reject) => {
        const giveUp = setTimeout(() => {
          observer.disconnect();
          resolve({
            synced: false,
            ms: Number.NaN,
            deferred: false,
            markerReadMsOutsideSync: 0,
          });
        }, 10_000);
        const observer = new MutationObserver(() => {
          observer.disconnect();
          clearTimeout(giveUp);
          probe.measureSync('preview', sourceTop).then(resolve, reject);
        });
        observer.observe(body, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      });
    },
    pendingSyncAfterPreviewChange: null,
  };
  window.scrollSyncProbe = probe;

  const getClientRects = Element.prototype.getClientRects;
  Element.prototype.getClientRects = function (this: Element) {
    if (!this.classList.contains('has-data-line')) {
      return getClientRects.call(this);
    }
    const start = performance.now();
    const rects = getClientRects.call(this);
    const end = performance.now();
    if (probe.countingMarkerReads) {
      probe.markerReadCount++;
    }
    probe.markerReadMs += end - start;
    probe.lastMarkerReadEnd = end;
    return rects;
  };

  const scrollTop = Object.getOwnPropertyDescriptor(
    Element.prototype,
    'scrollTop',
  );
  if (scrollTop?.get != null && scrollTop.set != null) {
    const { get, set } = scrollTop;
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      enumerable: scrollTop.enumerable,
      get,
      set(this: Element, value: number) {
        set.call(this, value);
        if (this === probe.watchedTarget) {
          probe.watchedWrite = {
            at: performance.now(),
            rafCallbackStart: probe.rafCallbackStart,
          };
        }
      },
    });
  }

  const requestFrame = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) =>
    requestFrame((time) => {
      const outer = probe.rafCallbackStart;
      probe.rafCallbackStart = performance.now();
      try {
        callback(time);
      } finally {
        probe.rafCallbackStart = outer;
      }
    });
};

const generateMarkdown = (blocks: number): string => {
  const units = Math.ceil(blocks / BLOCKS_PER_UNIT);
  return Array.from(
    { length: units },
    (_, i) => `## Section ${i + 1}

Paragraph ${i + 1}. Scroll sync keeps the editor and the preview showing the same part of the document while either pane scrolls.

- first item of list ${i + 1}
- second item of list ${i + 1}

| key | value |
| --- | --- |
| row ${i + 1} | cell ${i + 1} |

\`\`\`ts
const section${i + 1} = ${i + 1};
\`\`\`

![image ${i + 1}](${IMAGE_URL})`,
  ).join('\n\n');
};

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
};

const percentile = (values: number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
};

const summarize = (samples: SyncSample[]) => ({
  samples: samples.length,
  medianMs: median(samples.map((s) => s.ms)),
  p95Ms: percentile(
    samples.map((s) => s.ms),
    0.95,
  ),
  deferred: samples.filter((s) => s.deferred).length,
});

const openEditor = async (page: Page, created: CreatedPage, units: number) => {
  await page.goto(`/${created.pageId}`);
  await page.getByTestId('editor-button').click();
  await expect(page.locator(PREVIEW_BODY)).toContainText(`Section ${units}`, {
    timeout: 60_000,
  });
  await page.waitForFunction(
    (selector) =>
      Array.from(document.querySelectorAll(`${selector} img`)).every(
        (img) => (img as HTMLImageElement).complete,
      ),
    PREVIEW_BODY,
  );
  // Code blocks swap in their syntax highlighter some time after the first
  // render, on a large page after the images have loaded. Measure only once
  // the preview has stopped changing, so that the re-read this one-time swap
  // causes is not counted as a read while scrolling.
  await page.evaluate(
    ([selector, quietMs, timeoutMs]) =>
      new Promise<void>((resolve, reject) => {
        const body = document.querySelector(selector);
        if (body == null) {
          throw new Error('preview body is not rendered');
        }
        let timer = setTimeout(done, quietMs);
        const observer = new MutationObserver(() => {
          clearTimeout(timer);
          timer = setTimeout(done, quietMs);
        });
        const deadline = setTimeout(() => {
          clearTimeout(timer);
          observer.disconnect();
          reject(
            new Error(
              `the preview kept changing for ${timeoutMs}ms without scrolling (research.md Risk 「スクロールしているだけで読み直しが続く」)`,
            ),
          );
        }, timeoutMs);
        function done() {
          clearTimeout(deadline);
          observer.disconnect();
          resolve();
        }
        observer.observe(body, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true,
        });
      }),
    [PREVIEW_BODY, PREVIEW_QUIET_MS, PREVIEW_SETTLE_TIMEOUT_MS] as const,
  );
};

let created: CreatedPage | undefined;

test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'Timing is measured on Chromium only; CPU throttling needs CDP',
);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(installProbe, {
    editor: EDITOR_SCROLLER,
    preview: PREVIEW_SCROLLER,
    previewBody: PREVIEW_BODY,
  });
});

test.afterEach(async ({ page }) => {
  if (created) await deletePagesCompletely(page.request, [created]);
  created = undefined;
});

const setUpPage = async (
  page: Page,
  testInfo: TestInfo,
  blocks: number,
): Promise<{ markers: number; cpuThrottleRate: number }> => {
  const units = Math.ceil(blocks / BLOCKS_PER_UNIT);
  created = await createPage(page.request, {
    path: `/Sandbox/scroll-sync-performance-${blocks}-${testInfo.testId}-${Date.now()}`,
    body: generateMarkdown(blocks),
  });
  await openEditor(page, created, units);
  const markers = await page.locator(`${PREVIEW_BODY} .has-data-line`).count();

  const cpuThrottleRate =
    blocks <= MAX_THROTTLED_BLOCKS ? CPU_THROTTLE_RATE : 1;
  if (cpuThrottleRate !== 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', {
      rate: cpuThrottleRate,
    });
  }
  return { markers, cpuThrottleRate };
};

const report = (
  testInfo: TestInfo,
  result: {
    blocks: number;
    markers: number;
    cpuThrottleRate: number;
    scenario: string;
  } & Record<string, unknown>,
): void => {
  testInfo.annotations.push({
    type: 'scroll-sync-performance',
    description: JSON.stringify(result),
  });
};

// The longest case is the 5,000-block unthrottled scroll test.
const TEST_TIMEOUT_MS = 300_000;

const measuredMedians: MedianRecord[] = [];
const scrollMarkerReads: {
  blocks: number;
  cpuThrottleRate: number;
  scenario: Scenario;
  calls: number;
}[] = [];

const record = (
  testInfo: TestInfo,
  result: {
    blocks: number;
    markers: number;
    cpuThrottleRate: number;
    scenario: Scenario;
    medianMs: number;
  } & Record<string, unknown>,
): void => {
  report(testInfo, result);
  measuredMedians.push({
    blocks: result.blocks,
    cpuThrottleRate: result.cpuThrottleRate,
    scenario: result.scenario,
    medianMs: result.medianMs,
  });
};

// Serial only so that every size runs in one worker and the last test can
// compare their medians; fullyParallel tests cannot share values. Each test
// still opens its own page, so what it measures does not change. Serial mode
// skips the rest after a failure, so the criteria are all checked, softly, in
// the last test.
test.describe('scroll sync performance', () => {
  test.describe.configure({ mode: 'serial' });

  for (const blocks of BLOCK_COUNTS) {
    for (const direction of ['preview', 'editor'] as const) {
      test(`${direction} scroll sync on a page of about ${blocks} blocks`, async ({
        page,
      }, testInfo) => {
        test.setTimeout(TEST_TIMEOUT_MS);
        const { markers, cpuThrottleRate } = await setUpPage(
          page,
          testInfo,
          blocks,
        );

        // Scrolling continuously, after the images have loaded. One sync
        // before counting lets the marker cache make its first read, which it
        // defers to the first sync after the page opens (design.md,
        // preview-marker-cache); only reads during continued scrolling count.
        await page.evaluate(
          ([d, gap, step]) =>
            window.scrollSyncProbe.scrollSamples(d, 1, gap, step),
          [direction, SAMPLE_GAP_MS, STEP_PX] as const,
        );
        await page.evaluate(() => {
          window.scrollSyncProbe.markerReadCount = 0;
          window.scrollSyncProbe.countingMarkerReads = true;
        });
        const run = await page.evaluate(
          ([d, count, gap, step]) =>
            window.scrollSyncProbe.scrollSamples(d, count, gap, step),
          [
            direction,
            SCROLL_SAMPLES_PER_DIRECTION,
            SAMPLE_GAP_MS,
            STEP_PX,
          ] as const,
        );
        const markerGetClientRectsCalls = await page.evaluate(() => {
          window.scrollSyncProbe.countingMarkerReads = false;
          return window.scrollSyncProbe.markerReadCount;
        });
        expect(
          run.samples,
          `${direction} scroll should sync the other pane`,
        ).toHaveLength(SCROLL_SAMPLES_PER_DIRECTION);

        record(testInfo, {
          blocks,
          markers,
          cpuThrottleRate,
          scenario: `${direction}-scroll`,
          ...summarize(run.samples),
          unsynced: run.unsynced,
          markerGetClientRectsCalls,
        });
        scrollMarkerReads.push({
          blocks,
          cpuThrottleRate,
          scenario: `${direction}-scroll`,
          calls: markerGetClientRectsCalls,
        });
      });
    }

    test(`scroll sync after a preview change on a page of about ${blocks} blocks`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(TEST_TIMEOUT_MS);
      const { markers, cpuThrottleRate } = await setUpPage(
        page,
        testInfo,
        blocks,
      );

      // Type one character, then sync once by a preview scroll as soon as the
      // preview body has been rewritten.
      const previewScroller = page.locator(PREVIEW_SCROLLER);
      const previewMiddle = await previewScroller.evaluate((el) =>
        Math.round((el.scrollHeight - el.clientHeight) / 2),
      );
      await previewScroller.evaluate((el, top) => {
        el.scrollTop = top;
      }, previewMiddle);
      await page.waitForTimeout(SAMPLE_GAP_MS * 2);
      // Put the caret inside a paragraph so that every typed character changes
      // the rendered preview.
      const paragraphPoint = await page.evaluate((selector) => {
        const view = document.querySelector(selector)?.getBoundingClientRect();
        if (view == null) return null;
        const line = Array.from(document.querySelectorAll('.cm-line')).find(
          (el) => {
            const rect = el.getBoundingClientRect();
            return (
              el.textContent?.startsWith('Paragraph ') === true &&
              rect.top >= view.top &&
              rect.bottom <= view.bottom
            );
          },
        );
        const rect = line?.getBoundingClientRect();
        return rect == null ? null : { x: rect.left + 40, y: rect.top + 8 };
      }, EDITOR_SCROLLER);
      if (paragraphPoint == null) {
        throw new Error('no paragraph line is visible in the editor');
      }
      await page.mouse.click(paragraphPoint.x, paragraphPoint.y);

      const editSamples: SyncSample[] = [];
      let editUnsynced = 0;
      for (
        let i = 0;
        editSamples.length < EDIT_SAMPLES && i < EDIT_SAMPLES * 2;
        i++
      ) {
        const sourceTop = previewMiddle + (i % 2 === 0 ? 150 : -150);
        await page.evaluate(
          (top) => window.scrollSyncProbe.armSyncAfterPreviewChange(top),
          sourceTop,
        );
        await page.keyboard.type('x');
        const sample = await page.evaluate(
          () => window.scrollSyncProbe.pendingSyncAfterPreviewChange,
        );
        if (sample?.synced) {
          editSamples.push(sample);
        } else {
          editUnsynced++;
        }
        await page.waitForTimeout(SAMPLE_GAP_MS * 2);
      }
      expect(
        editSamples,
        'preview scroll after a preview change should sync the editor',
      ).toHaveLength(EDIT_SAMPLES);

      record(testInfo, {
        blocks,
        markers,
        cpuThrottleRate,
        scenario: 'after-preview-change',
        ...summarize(editSamples),
        unsynced: editUnsynced,
        markerReadOutsideSyncMedianMs: median(
          editSamples.map((s) => s.markerReadMsOutsideSync),
        ),
      });
    });
  }

  test('compare the medians across sizes and with the current implementation', () => {
    test.skip(measuredMedians.length === 0, 'no size was measured in this run');

    const checks: Record<string, unknown>[] = [];
    const checkTiming = (
      check: Record<string, unknown> & { pass: boolean },
      message: string,
    ) => {
      checks.push({ ...check, asserted: TIMING_CHECKS });
      if (TIMING_CHECKS) {
        expect.soft(check.pass, message).toBe(true);
      }
    };
    for (const reads of scrollMarkerReads) {
      checks.push({ check: 'no-marker-reads-while-scrolling', ...reads });
      expect
        .soft(
          reads.calls,
          `marker getClientRects calls while ${reads.scenario} at ${reads.blocks} blocks (CPU x${reads.cpuThrottleRate})`,
        )
        .toBe(0);
    }
    for (const measured of measuredMedians) {
      const smallest = measuredMedians.find(
        (m) =>
          m.blocks === BLOCK_COUNTS[0] &&
          m.scenario === measured.scenario &&
          m.cpuThrottleRate === measured.cpuThrottleRate,
      );
      if (smallest != null && smallest !== measured) {
        const pass =
          measured.medianMs <= smallest.medianMs * MAX_RATIO_TO_SMALLEST ||
          measured.medianMs - smallest.medianMs < MAX_DIFF_TO_SMALLEST_MS;
        checkTiming(
          {
            check: 'vs-smallest',
            ...measured,
            smallestMs: smallest.medianMs,
            pass,
          },
          `${measured.scenario} at ${measured.blocks} blocks (CPU x${measured.cpuThrottleRate}): ${measured.medianMs}ms vs ${smallest.medianMs}ms at ${smallest.blocks} blocks`,
        );
      }

      const current = CURRENT_MEDIANS.find(
        (c) =>
          c.blocks === measured.blocks &&
          c.scenario === measured.scenario &&
          c.cpuThrottleRate === measured.cpuThrottleRate,
      );
      if (current != null) {
        const limitMs =
          current.medianMs < SMALL_CURRENT_MS
            ? MAX_MS_WHEN_CURRENT_IS_SMALL
            : current.medianMs * MAX_RATIO_TO_CURRENT;
        const pass = measured.medianMs <= limitMs;
        checkTiming(
          {
            check: 'vs-current',
            ...measured,
            currentMs: current.medianMs,
            limitMs,
            pass,
          },
          `${measured.scenario} at ${measured.blocks} blocks (CPU x${measured.cpuThrottleRate}): ${measured.medianMs}ms vs the current ${current.medianMs}ms (limit ${limitMs}ms)`,
        );
      }
    }
    test.info().annotations.push({
      type: 'scroll-sync-performance-checks',
      description: JSON.stringify(checks),
    });
  });
});
