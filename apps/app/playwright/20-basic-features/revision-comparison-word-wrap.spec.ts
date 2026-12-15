import { expect, type Page, test } from '@playwright/test';

import {
  type CreatedPage,
  createPage,
  deletePagesCompletely,
  updatePage,
} from '../utils/api';

const longLine = (label: string): string =>
  `- ${label}: ${'a long sentence that does not fit in one side of the diff, '.repeat(6)}end`;

const unchanged = Array.from({ length: 12 }, (_, i) => `unchanged line ${i}`);

// Two hunks. The first has a changed long line followed by a short one, an empty
// line, a line only the source has and a line only the target has; the unchanged
// lines around those two keep diff2html from pairing them as one replacement. The
// second has a line that is long on the target side only.
const sourceBody = [
  longLine('changed'),
  'short line after the changed one',
  '',
  'kept line A',
  longLine('removed in the target'),
  'kept line B',
  'kept line C',
  ...unchanged,
  'short in the source',
  '',
].join('\n');

const targetBody = [
  longLine('changed in the target'),
  'short line after the changed one',
  '',
  'kept line A',
  'kept line B',
  longLine('added in the target'),
  'kept line C',
  ...unchanged,
  longLine('long in the target only'),
  '',
].join('\n');

type CellRect = { top: number; height: number };
type Layout = {
  // per diff row: line number cell and code cell of the source, then of the target
  rows: CellRect[][];
  overflowingLines: number;
};

const measureLayout = (page: Page): Promise<Layout> =>
  page.evaluate(() => {
    const sides = [...document.querySelectorAll('.d2h-file-side-diff')].map(
      (side) => [...side.querySelectorAll('tr')],
    );
    // relative to the diff, so that scrolling between two measurements does not count
    const origin =
      document.querySelector('.d2h-files-diff')?.getBoundingClientRect().top ??
      0;
    const rectOf = (cell: Element) => {
      const { top, height } = cell.getBoundingClientRect();
      return { top: top - origin, height };
    };
    const [sourceRows, targetRows] = sides;
    return {
      rows: sourceRows.map((row, i) =>
        [...row.children, ...targetRows[i].children].map(rectOf),
      ),
      overflowingLines: [
        ...document.querySelectorAll<HTMLElement>('.d2h-code-line-ctn'),
      ].filter((line) => line.scrollWidth > line.clientWidth + 1).length,
    };
  });

test.describe('Word wrap in the revision comparison', () => {
  let createdPage: CreatedPage | undefined;

  test.afterEach(async ({ request }) => {
    if (createdPage != null) {
      await deletePagesCompletely(request, [createdPage]);
      createdPage = undefined;
    }
  });

  test('keeps paired rows aligned while long lines are wrapped', async ({
    page,
    request,
  }, testInfo) => {
    const source = await createPage(request, {
      path: `/revision-comparison-word-wrap-${testInfo.project.name.replace('/', '-')}-${testInfo.retry}`,
      body: sourceBody,
    });
    createdPage = source;
    createdPage = await updatePage(request, source, targetBody);

    await page.goto(
      `/${source.pageId}?compare=${source.revisionId}...${createdPage.revisionId}`,
    );
    const toggle = page.getByRole('button', { name: 'Wrap long lines' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.d2h-diff-table')).toHaveCount(2);
    // each side has an empty row facing a line that only the other side has
    const emptyRow = 'td.d2h-code-side-linenumber.d2h-emptyplaceholder';
    const sides = page.locator('.d2h-file-side-diff');
    await expect(sides.first().locator(emptyRow)).not.toHaveCount(0);
    await expect(sides.last().locator(emptyRow)).not.toHaveCount(0);

    const unwrapped = await measureLayout(page);
    expect(unwrapped.overflowingLines).toBeGreaterThan(0);

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');

    const wrapped = await measureLayout(page);
    expect(wrapped.rows.length).toBeGreaterThan(unchanged.length);
    expect(wrapped.overflowingLines).toBe(0);
    // some row must really have grown, or the checks below prove nothing
    const rowHeights = wrapped.rows.map((cells) => cells[0].height);
    expect(Math.max(...rowHeights)).toBeGreaterThan(
      Math.min(...rowHeights) * 2,
    );
    for (const cells of wrapped.rows) {
      const [first, ...rest] = cells;
      expect(cells).toHaveLength(4);
      for (const cell of rest) {
        expect(cell.top).toBeCloseTo(first.top, 0);
        expect(cell.height).toBeCloseTo(first.height, 0);
      }
    }

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    const restored = await measureLayout(page);
    expect(restored.overflowingLines).toBe(unwrapped.overflowingLines);
    restored.rows.flat().forEach((cell, i) => {
      const before = unwrapped.rows.flat()[i];
      expect(cell.top).toBeCloseTo(before.top, 0);
      expect(cell.height).toBeCloseTo(before.height, 0);
    });
  });
});
