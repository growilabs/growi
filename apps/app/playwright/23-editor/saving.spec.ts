import { expect, test } from '@playwright/test';
import path from 'path';

import { appendTextToEditorUntilContains } from '../utils/append-text-to-editor-until-contains';

test('Successfully create page under specific path', async ({ page }) => {
  const newPagePath = '/child';
  const openPageCreateModalShortcutKey = 'c';

  await page.goto('/Sandbox');

  await expect(async () => {
    await page.keyboard.press(openPageCreateModalShortcutKey);
    await expect(page.getByTestId('page-create-modal')).toBeVisible({
      timeout: 1000,
    });
  }).toPass();
  page
    .getByTestId('page-create-modal')
    .locator('.rbt-input-main')
    .fill(newPagePath);
  page.getByTestId('btn-create-page-under-below').click();
  await page.getByTestId('view-button').click();

  const createdPageId = path.basename(page.url());
  expect(createdPageId.length).toBe(24);
});

test('Successfully create an untitled page under the initial parent path', async ({
  page,
}) => {
  const openPageCreateModalShortcutKey = 'c';

  await page.goto('/Sandbox');

  await expect(async () => {
    await page.keyboard.press(openPageCreateModalShortcutKey);
    await expect(page.getByTestId('page-create-modal')).toBeVisible({
      timeout: 1000,
    });
  }).toPass();
  const createResponsePromise = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' &&
      new URL(res.url()).pathname === '/_api/v3/page',
  );
  // keep the initial value '/Sandbox/' as is
  await page.getByTestId('btn-create-page-under-below').click();

  const createResponse = await createResponsePromise;
  expect(createResponse.ok()).toBe(true);
  const { page: createdPage } = await createResponse.json();
  expect(createdPage.path).toMatch(/^\/Sandbox\/[^/]+$/);

  // The Sandbox page's own URL is already a page id, so wait for this exact one
  await expect(page).toHaveURL(new RegExp(`/${createdPage._id}(#edit)?$`));
});

test('Successfully updating a page using a shortcut on a previously created page', async ({
  page,
}) => {
  const body1 = 'hello';
  const body2 = ' world!';
  const savePageShortcutKey = 'Control+s';

  await page.goto('/Sandbox/child');

  // 1st
  await page.getByTestId('editor-button').click();
  await expect(page.getByTestId('grw-editor-navbar-bottom')).toBeVisible();
  await appendTextToEditorUntilContains(page, body1);
  await page.keyboard.press(savePageShortcutKey);
  await page.getByTestId('view-button').click();
  await expect(page.locator('.main')).toContainText(body1);

  // 2nd
  await page.getByTestId('editor-button').click();
  await expect(page.getByTestId('grw-editor-navbar-bottom')).toBeVisible();
  await appendTextToEditorUntilContains(page, body1 + body2);
  await page.keyboard.press(savePageShortcutKey);
  await page.getByTestId('view-button').click();
  await expect(page.locator('.main')).toContainText(body1 + body2);
});
