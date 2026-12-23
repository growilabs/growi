import { expect, type Locator, test } from '@playwright/test';

import {
  type CreatedPage,
  createPage,
  deletePagesCompletely,
} from '../utils/api';

const SECTION_COUNT = 60;

// A heading is much taller in the preview than in the editor, so aligning the
// panes anywhere but at their center shows different sections there.
const body = Array.from(
  { length: SECTION_COUNT },
  (_, i) => `## Section ${i + 1}`,
).join('\n\n');

let created: CreatedPage | undefined;

test.afterEach(async ({ page }) => {
  if (created != null) await deletePagesCompletely(page.request, [created]);
  created = undefined;
});

const sectionAtCenter = (pane: Locator): Promise<number> =>
  pane.evaluate((el) => {
    const { top, height } = el.getBoundingClientRect();
    const center = top + height / 2;
    const sections = Array.from(el.querySelectorAll('.cm-line, h2')).flatMap(
      (candidate) => {
        const number = candidate.textContent?.match(/Section (\d+)/)?.[1];
        if (number == null) return [];
        const rect = candidate.getBoundingClientRect();
        const distance = Math.abs((rect.top + rect.bottom) / 2 - center);
        return [{ number: Number(number), distance }];
      },
    );
    return sections.reduce((a, b) => (b.distance < a.distance ? b : a)).number;
  });

const distanceToBottom = (pane: Locator): Promise<number> =>
  pane.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);

test('keeps the editor and the preview on the same content at the center and at the bottom', async ({
  page,
}, testInfo) => {
  created = await createPage(page.request, {
    path: `/Sandbox/scroll-sync-${testInfo.testId}-${Date.now()}`,
    body,
  });
  await page.goto(`/${created.pageId}`);
  await page.getByTestId('editor-button').click();

  const editor = page.locator('.cm-scroller');
  const preview = page.locator('.page-editor-preview-container');
  const lastSection = preview.getByRole('heading', {
    name: `Section ${SECTION_COUNT}`,
  });
  await expect(lastSection).toBeAttached();

  for (const [source, target] of [
    [editor, preview],
    [preview, editor],
  ]) {
    await source.hover();

    await page.mouse.wheel(0, -100_000);
    await expect
      .poll(() => target.evaluate((el) => el.scrollTop))
      .toBeLessThanOrEqual(1);

    await page.mouse.wheel(0, 1_000);
    await expect(async () => {
      const sourceSection = await sectionAtCenter(source);
      const targetSection = await sectionAtCenter(target);
      expect(sourceSection).toBeGreaterThan(15);
      expect(Math.abs(sourceSection - targetSection)).toBeLessThanOrEqual(1);
    }).toPass();

    await page.mouse.wheel(0, 100_000);
    await expect.poll(() => distanceToBottom(source)).toBeLessThanOrEqual(1);
    await expect.poll(() => distanceToBottom(target)).toBeLessThanOrEqual(1);
    await expect(lastSection).toBeInViewport();
  }
});
