import { expect, type Page } from '@playwright/test';

import { waitForEditorSync } from './wait-for-editor-sync';

export const appendTextToEditorUntilContains = async (
  page: Page,
  text: string,
) => {
  await waitForEditorSync(page);
  await page.locator('.cm-content').fill(text);
  await expect(page.getByTestId('page-editor-preview-body')).toContainText(
    text,
  );
};
