import { expect, type Page } from '@playwright/test';

/**
 * Saving is refused until the editor has synced with the server. A click on the
 * save button waits for that by itself; wait with this before typing or before
 * saving with the keyboard.
 */
export const waitForEditorSync = async (page: Page) => {
  await expect(page.getByTestId('save-page-btn')).toBeEnabled();
};
