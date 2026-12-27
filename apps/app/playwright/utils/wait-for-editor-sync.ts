import { expect, type Page } from '@playwright/test';

/**
 * The editor ignores typing and the save key until it has synced with the server.
 * `fill()` and a click on the save button wait for that by themselves; call this
 * before using the keyboard.
 */
export const waitForEditorSync = async (page: Page) => {
  await expect(page.getByTestId('save-page-btn')).toBeEnabled();
};
