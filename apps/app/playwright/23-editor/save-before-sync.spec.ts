import { expect, test } from '@playwright/test';

test('The page can be neither edited nor saved until the editor has synced', async ({
  page,
}) => {
  // The collaborative editing server is out of reach while HTTP works, as behind
  // a proxy which does not pass WebSocket through.
  let isReachable = false;
  await page.routeWebSocket(/\/yjs\//, (ws) => {
    if (isReachable) {
      ws.connectToServer();
    } else {
      ws.close();
    }
  });
  const updateRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/_api/v3/page') && request.method() === 'PUT') {
      updateRequests.push(request.url());
    }
  });

  await page.goto('/Sandbox');
  await page.getByTestId('editor-button').click();
  const saveButton = page.getByTestId('save-page-btn');
  const editor = page.locator('.cm-content');
  const alert = page.getByRole('status').filter({ hasText: '/yjs' });
  await expect(alert).toBeVisible();
  await expect(saveButton).toBeDisabled();

  await editor.click();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.type('typed too early');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(editor).toHaveText('');

  isReachable = true;
  await expect(saveButton).toBeEnabled();
  await expect(alert).toBeHidden();
  await expect(editor).not.toContainText('typed too early');
  expect(updateRequests).toHaveLength(0);

  // the editor has kept the focus
  await page.keyboard.type('typed after the sync');
  await expect(editor).toContainText('typed after the sync');
});
