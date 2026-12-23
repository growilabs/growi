import { expect, type Page, test } from '@playwright/test';

import {
  createAttachmentSearchFixture,
  getAttachmentSearchConfig,
} from '../utils/api';

// Every scenario shares the GROWI-wide feature switch and search index, so this
// is the only E2E file that turns attachment full-text search on.
test.describe.configure({ mode: 'serial' });

test.describe('attachment full-text search', () => {
  const fixture = createAttachmentSearchFixture();

  test.beforeAll(async ({ request }) => {
    await fixture.setUp(request);
  });

  test.afterAll(async ({ request }) => {
    await fixture.tearDown(request);
    // The E2E files that follow expect the feature off
    const config = await getAttachmentSearchConfig(request);
    expect(config.isAttachmentFullTextSearchEnabled).toBe(false);
  });

  // The list and the preview show a path as links per segment
  const pageName = (path: string): string => path.split('/').at(-1) ?? path;

  const openSearch = async (page: Page): Promise<void> => {
    await page.goto(`/_search?q=${fixture.data.keyword}`);
    await expect(page.getByTestId('search-result-base')).toBeVisible();
  };

  const switchSearchTarget = async (
    page: Page,
    target: 'All' | 'Attachments only',
  ): Promise<void> => {
    // Clicks, not the keyboard: see tasks.md Implementation Notes 5.1
    await page.getByRole('button', { name: /^Search target:/ }).click();
    await page
      .locator('.search-control .dropdown-menu.show')
      .getByRole('menuitem', { name: target, exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: `Search target: ${target}` }),
    ).toBeVisible();
  };

  const attachmentMatchButton = (page: Page, fileName: string) =>
    page.getByRole('button', {
      name: `Attachment matches: 1 (${fileName})`,
      exact: true,
    });

  const attachmentRow = (page: Page, fileName: string, pagePath: string) =>
    page.getByRole('button', {
      name: `${fileName}, attached to ${pagePath}`,
      exact: true,
    });

  // On the snippet: the middle of a row can be one of its links, which navigate
  const selectAttachmentRow = async (
    page: Page,
    fileName: string,
    pagePath: string,
  ): Promise<void> => {
    await attachmentRow(page, fileName, pagePath)
      .getByText(fixture.data.keyword)
      .first()
      .click();
  };

  const previewTab = (page: Page, name: string | RegExp) =>
    page.getByTestId('search-result-content').getByRole('tab', { name });

  const attachmentsPanel = (page: Page) =>
    page.getByTestId('search-result-content').getByRole('tabpanel', {
      name: /^Attachment matches/,
    });

  test('"All" shows the match button on the row, which opens the attachment matches in the preview', async ({
    page,
  }) => {
    const { bodyMatchPage } = fixture.data;
    const { attachment } = bodyMatchPage;
    await openSearch(page);

    // Page search does not find a page whose only match is its attachment
    const rows = page.getByTestId('search-result-list').getByRole('listitem');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(pageName(bodyMatchPage.path));

    await attachmentMatchButton(page, attachment.originalName).click();

    await expect(previewTab(page, 'Attachment matches 1')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const panel = attachmentsPanel(page);
    await expect(panel.getByText(attachment.originalName)).toBeVisible();

    const openLink = panel.getByRole('link', { name: 'Open', exact: true });
    const popupPromise = page.waitForEvent('popup');
    await openLink.click();
    const popup = await popupPromise;
    await expect(popup).toHaveURL(new RegExp(`/attachment/${attachment.id}$`));
  });

  test('"Attachments only" lists each attachment as a row, and selecting one shows it first in the parent page preview', async ({
    page,
  }) => {
    const { bodyMatchPage, attachmentOnlyPage } = fixture.data;
    const { path, attachments } = attachmentOnlyPage;
    const [first, second] = attachments;
    await openSearch(page);
    await switchSearchTarget(page, 'Attachments only');

    await expect(
      attachmentRow(
        page,
        bodyMatchPage.attachment.originalName,
        bodyMatchPage.path,
      ),
    ).toBeVisible();
    // The page whose body does not match is found through its attachments,
    // one row each
    await expect(attachmentRow(page, first.originalName, path)).toBeVisible();
    await expect(attachmentRow(page, second.originalName, path)).toBeVisible();

    const panelItems = attachmentsPanel(page).getByRole('listitem');
    const expectFirstInPreview = async (fileName: string): Promise<void> => {
      await expect(
        page.getByTestId('search-result-content').getByRole('heading', {
          level: 1,
          name: pageName(path),
        }),
      ).toBeVisible();
      await expect(previewTab(page, 'Attachment matches 2')).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expect(panelItems).toHaveCount(2);
      await expect(panelItems.first()).toContainText(fileName);
    };

    // Both, so the check holds whichever one the server ranks first
    await selectAttachmentRow(page, first.originalName, path);
    await expectFirstInPreview(first.originalName);
    await selectAttachmentRow(page, second.originalName, path);
    await expectFirstInPreview(second.originalName);
  });

  test('switching to "Content" after selecting an attachment of a page whose body also matches shows the body match', async ({
    page,
  }) => {
    const { keyword, bodyMatchPage } = fixture.data;
    await openSearch(page);
    await switchSearchTarget(page, 'Attachments only');

    await selectAttachmentRow(
      page,
      bodyMatchPage.attachment.originalName,
      bodyMatchPage.path,
    );
    await expect(previewTab(page, 'Attachment matches 1')).toHaveAttribute(
      'aria-selected',
      'true',
    );

    await previewTab(page, 'Content').click();

    // The fixture body puts the match below the first screen, so it is in view
    // only if the body scrolled to it.
    const bodyMatch = page
      .locator('#search-result-content-body-container .highlighted-keyword')
      .filter({ hasText: keyword })
      .first();
    await expect(bodyMatch).toBeVisible();
    await expect(bodyMatch).toBeInViewport();
  });

  test('below lg, the match button shows the attachment matches in a modal', async ({
    page,
  }) => {
    const { bodyMatchPage } = fixture.data;
    const { attachment } = bodyMatchPage;
    // Bootstrap's lg breakpoint is 992px
    await page.setViewportSize({ width: 800, height: 1024 });
    await openSearch(page);

    await attachmentMatchButton(page, attachment.originalName).click();

    const modal = page.getByRole('dialog');
    await expect(
      modal.getByRole('heading', { name: 'Attachment matches 1' }),
    ).toBeVisible();
    await expect(modal.getByText(attachment.originalName)).toBeVisible();
    await expect(
      modal.getByRole('link', { name: 'Open', exact: true }),
    ).toHaveAttribute('href', `/attachment/${attachment.id}`);
  });

  // Last: the rebuild replaces the indices the other scenarios search
  test('rebuilding with attachments in the admin page shows the attachment progress through to completion', async ({
    page,
  }) => {
    await page.goto('/admin/search');
    const rebuildSection = page.locator('#page-index-rebuild');
    await expect(
      rebuildSection.getByRole('checkbox', { name: 'Include attachments' }),
    ).toBeChecked();

    const hold = fixture.holdExtraction();
    try {
      await rebuildSection
        .getByRole('button', { name: 'Rebuild page data index' })
        .click();
      // The held attachment comes last in the walk, so the ones before it
      // have been processed by now
      await hold.reached;
      await expect(
        rebuildSection.getByText(/^Attachments: [1-9]\d* \/ \d+ processed$/),
      ).toBeVisible();
    } finally {
      hold.release();
    }

    // Earlier local runs may leave other attachments, so the counts vary
    await expect(
      rebuildSection.getByText(/^Attachments indexed: \d+ \/ \d+$/),
    ).toBeVisible();
  });
});
