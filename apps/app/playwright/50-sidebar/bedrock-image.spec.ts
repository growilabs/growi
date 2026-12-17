import { expect, test } from '@playwright/test';

test('a long Bedrock model ID leaves the preview and Send button visible', async ({
  page,
}) => {
  // The sidebar is gated by the server AI flag. No model request or settings write is needed.
  const status = await page.request.get('/_api/v3/ai-settings');
  expect(status.ok()).toBe(true);
  test.skip(
    !(await status.json()).aiEnabled,
    'The chat sidebar requires AI to be enabled.',
  );

  const modelId =
    'runtime/messages/us.anthropic.claude-haiku-4-5-20251001-v1:0';
  const key = `bedrock/${modelId}`;
  await page.route('**/_api/v3/mastra/models', (route) =>
    route.fulfill({
      json: {
        models: [{ key, modelId, displayName: modelId, provider: 'bedrock' }],
        selectedModelKey: key,
      },
    }),
  );
  await page.goto('/');
  await page.getByText('growi_ai', { exact: true }).first().click();
  await page.getByText('New Chat', { exact: true }).first().click();
  const form = page.locator('form:has(input[name=message])');
  await expect(form.getByRole('combobox')).toContainText(modelId);
  await page
    .locator('input[aria-label="Upload files"]')
    .last()
    .setInputFiles({
      name: 'blue.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAQUlEQVR4nO3OQQ0AMBAEofNvupWx8yBBAHf3YvYDISEhoZj9QEhISChmPxASEhKK2Q+EhISEYvYDISEhoZj9oB368AX3eWaj93YAAAAASUVORK5CYII=',
        'base64',
      ),
    });

  for (const width of [1400, 390]) {
    await page.setViewportSize({ width, height: 830 });
    await expect(page.getByAltText('blue.png')).toBeVisible();
    await expect(form.getByRole('button', { name: 'Submit' })).toBeInViewport({
      ratio: 1,
    });
    await expect
      .poll(() =>
        form.evaluate((element) => element.scrollWidth - element.clientWidth),
      )
      .toBeLessThanOrEqual(1);
    await expect(form.getByTitle(`Amazon Bedrock · ${modelId}`)).toBeVisible();
  }
});
