import { expect, type Locator, type Page, test } from '@playwright/test';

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

test.describe('What the user sees around the sync', () => {
  const LINES = Array.from({ length: 40 }, (_, i) =>
    i % 10 === 0 ? `# heading ${i}` : `line ${i}`,
  );

  /** Delays what the collaborative editing server sends, from `hold` to `release` */
  const setupPage = async (page: Page) => {
    let isHeld = false;
    let held: (() => void)[] = [];
    await page.routeWebSocket(/\/yjs\//, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((message) => {
        if (isHeld) {
          held.push(() => ws.send(message));
        } else {
          ws.send(message);
        }
      });
    });

    const path = `/before-sync-${Date.now()}-${test.info().parallelIndex}`;
    const res = await page.request.post('/_api/v3/page', {
      data: { path, body: LINES.join('\n'), grant: 1 },
    });
    expect(res.ok()).toBe(true);
    await page.goto(path);

    return {
      editor: page.locator('.cm-content'),
      saveButton: page.getByTestId('save-page-btn'),
      hold: () => {
        isHeld = true;
      },
      release: () => {
        isHeld = false;
        for (const send of held) send();
        held = [];
      },
    };
  };

  /** Leaves the text which is shown when the page is edited next time */
  const editOnce = async (page: Page, saveButton: Locator) => {
    await page.getByTestId('editor-button').click();
    await expect(saveButton).toBeEnabled();
    await page.getByTestId('view-button').click();
  };

  test('the caret stays where the user has put it', async ({ page }) => {
    const { editor, saveButton, hold, release } = await setupPage(page);
    await editOnce(page, saveButton);

    hold();
    await page.getByTestId('editor-button').click();
    await editor.getByText('line 3', { exact: true }).click();
    await page.keyboard.press('End');
    await expect(saveButton).toBeDisabled();
    release();
    await expect(saveButton).toBeEnabled();

    await page.keyboard.type(' typed');
    await expect(editor.getByText('line 3 typed')).toBeVisible();
  });

  for (const visit of ['first', 'second']) {
    test(`the caret goes to the heading whose edit button was clicked, on the ${visit} visit`, async ({
      page,
    }) => {
      const { editor, saveButton, hold, release } = await setupPage(page);
      if (visit === 'second') {
        await editOnce(page, saveButton);
      }

      hold();
      const heading = page.getByRole('heading', { name: 'heading 20' });
      await heading.hover();
      await heading.getByRole('button').click();
      await expect(saveButton).toBeDisabled();
      release();
      await expect(saveButton).toBeEnabled();

      await page.keyboard.type(' typed');
      await expect(editor.getByText('# heading 20 typed')).toBeVisible();
    });
  }

  for (const { by, caretLine, finishes } of [
    {
      by: 'the edit button',
      caretLine: '# heading 0',
      finishes: 'in the view',
    },
    {
      by: 'the edit button of a heading',
      caretLine: '# heading 20',
      finishes: 'in the view',
    },
    {
      by: 'the edit button of a heading',
      caretLine: '# heading 20',
      finishes: 'after coming back',
    },
  ]) {
    test(`the link to a file whose upload finishes ${finishes} goes to the end of the text and leaves the caret alone, on coming back by ${by}`, async ({
      page,
    }) => {
      const { editor, saveButton } = await setupPage(page);
      let finishUpload = () => {};
      const isUploadAllowed = new Promise<void>((resolve) => {
        finishUpload = resolve;
      });
      await page.route('**/_api/v3/attachment', async (route) => {
        await isUploadAllowed;
        await route.continue();
      });
      await page.getByTestId('editor-button').click();
      await expect(saveButton).toBeEnabled();

      const uploading = page.waitForRequest('**/_api/v3/attachment');
      await page
        .locator('.dropzone > input[type=file]')
        .first()
        .setInputFiles({
          name: 'a.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('x'),
        });
      await uploading;
      await page.getByTestId('view-button').click();
      const finishAndWait = async () => {
        const uploaded = page.waitForResponse('**/_api/v3/attachment');
        finishUpload();
        await uploaded;
      };
      if (finishes === 'in the view') {
        await finishAndWait();
      }

      const heading = page.getByRole('heading', { name: 'heading 20' });
      const editButton =
        by === 'the edit button'
          ? page.getByTestId('editor-button')
          : heading.getByRole('button');
      await heading.hover();
      await editButton.click();
      if (finishes === 'after coming back') {
        await expect(saveButton).toBeEnabled();
        await finishAndWait();
      }

      const lastLine = '.cm-line:has-text("line 39")';
      await expect(editor.locator(`${lastLine} + .cm-line`)).toHaveText('');
      await expect(
        editor.locator(`${lastLine} + .cm-line + .cm-line`),
      ).toHaveText(/^\[a\.txt\]\(\/attachment\/\w+\)$/);

      await page.keyboard.press('End');
      await page.keyboard.type(' typed');
      await expect(editor.getByText(`${caretLine} typed`)).toBeVisible();
    });
  }

  test('the toolbar buttons do not overlap in a narrow editor', async ({
    page,
  }) => {
    const { saveButton } = await setupPage(page);
    // as beside a wide sidebar
    await page.addStyleTag({
      content: '.page-editor-editor-container { max-width: 400px; }',
    });
    await page.getByTestId('editor-button').click();
    await expect(saveButton).toBeEnabled();
    const toolbar = page.getByTestId('page-editor');
    const button = (name: string) => toolbar.getByRole('button', { name });
    await button('match_case').click();

    // set once the tools have slid out
    await expect(
      toolbar
        .locator('.collapse.show')
        .getByRole('button', { name: 'format_bold' }),
    ).toBeVisible();
    const last = await button('file_copy').boundingBox();
    const guide = await button('editor_guide').boundingBox();
    expect(guide?.x).toBeGreaterThanOrEqual(
      (last?.x ?? 0) + (last?.width ?? Number.POSITIVE_INFINITY),
    );
  });
});
