import { expect, type Page, test } from '@playwright/test';

// The editor cannot reach the collaborative editing server while HTTP works,
// as behind a proxy which does not pass WebSocket through.
const blockCollaborationSocket = (page: Page) =>
  page.routeWebSocket(/\/yjs\//, (ws) => ws.close());

for (const operation of ['the Update button', 'the shortcut key'] as const) {
  test(`Saving with ${operation} before the editor has synced keeps the page body`, async ({
    page,
  }) => {
    await blockCollaborationSocket(page);
    const updateRequests: string[] = [];
    page.on('request', (request) => {
      if (
        request.url().endsWith('/_api/v3/page') &&
        request.method() === 'PUT'
      ) {
        updateRequests.push(request.url());
      }
    });

    await page.goto('/Sandbox');
    await page.getByTestId('editor-button').click();
    const saveButton = page.getByTestId('save-page-btn');
    await expect(saveButton).toBeDisabled();

    if (operation === 'the Update button') {
      // force: the button is aria-disabled, but a user can still click it
      await saveButton.click({ force: true });
    } else {
      await page.locator('.cm-content').click();
      await page.keyboard.press('ControlOrMeta+s');
    }

    await expect(page.locator('.Toastify__toast--warning')).toContainText(
      '/yjs',
    );
    expect(updateRequests).toHaveLength(0);
  });
}
