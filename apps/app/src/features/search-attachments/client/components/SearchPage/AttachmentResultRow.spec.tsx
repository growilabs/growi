// @vitest-environment happy-dom

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mock } from 'vitest-mock-extended';

import type { IPageWithSearchMeta } from '~/interfaces/search';

import type { IAttachmentHit } from '../../../interfaces/attachment-search';
import type { AttachmentRow } from '../../utils/to-attachment-rows';
import { AttachmentResultRow } from './AttachmentResultRow';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));

const PAGE_ID = 'page-1';
const PAGE_PATH = '/Projects/Reports/Q3 summary';
const page = mock<IPageWithSearchMeta>({
  data: { _id: PAGE_ID, path: PAGE_PATH },
});

const hit = (overrides: Partial<IAttachmentHit> = {}): IAttachmentHit => ({
  attachmentId: 'att-1',
  pageId: PAGE_ID,
  fileName: 'stored-name',
  originalName: 'quarterly-report.pdf',
  fileFormat: 'application/pdf',
  fileSize: 2048,
  snippets: [
    { text: 'the ', highlighted: false },
    { text: 'budget', highlighted: true },
  ],
  pageNumber: 3,
  label: '3',
  ...overrides,
});

const rowOf = (best: IAttachmentHit): AttachmentRow => ({
  attachmentId: best.attachmentId,
  pageId: best.pageId,
  best,
  page,
});

const renderRow = (best: IAttachmentHit = hit()) => {
  const onSelect = vi.fn();
  const row = rowOf(best);
  render(
    <ul>
      <AttachmentResultRow
        row={row}
        isSelected={false}
        listItemIndex={0}
        listSize={1}
        onSelect={onSelect}
      />
    </ul>,
  );
  const rowButton = screen.getByRole('button', {
    name: /search_result\.attachment_search\.row_aria_label/,
  });
  return { row, onSelect, rowButton };
};

// Keep the test page where it is. Capture phase, because the links stop
// their clicks from bubbling.
const preventNavigation = (event: MouseEvent): void => {
  if (event.target instanceof Element && event.target.closest('a') != null) {
    event.preventDefault();
  }
};
beforeAll(() => {
  document.addEventListener('click', preventNavigation, true);
});
afterAll(() => {
  document.removeEventListener('click', preventNavigation, true);
});

describe('AttachmentResultRow', () => {
  it('shows the format icon, the file name, the location, the size, the snippet and where it is attached', () => {
    const { rowButton } = renderRow();

    expect(rowButton.textContent).toContain('picture_as_pdf');
    expect(
      within(rowButton).getByTitle('quarterly-report.pdf').textContent,
    ).toBe('quarterly-report.pdf');
    expect(rowButton.textContent).toContain(
      'search_result.attachment_search.location.page {"pageNumber":"3"}',
    );
    expect(rowButton.textContent).toContain('2.05 kB');
    expect(within(rowButton).getByText('budget').tagName).toBe('MARK');
    expect(rowButton.textContent).toContain(
      'search_result.attachment_search.attached_to',
    );
    expect(rowButton.textContent).toContain('Q3 summary');
    expect(rowButton.textContent).not.toContain(
      'search_result.attachment_search.filename_only_match',
    );
  });

  it('says only the file name matched when there is no snippet', () => {
    const { rowButton } = renderRow(hit({ snippets: [] }));

    expect(rowButton.textContent).toContain(
      'search_result.attachment_search.filename_only_match',
    );
  });

  it('names the row by its file and the page it is attached to', () => {
    const { rowButton } = renderRow();

    expect(rowButton.getAttribute('aria-label')).toBe(
      `search_result.attachment_search.row_aria_label ${JSON.stringify({
        fileName: 'quarterly-report.pdf',
        pagePath: PAGE_PATH,
      })}`,
    );
  });

  it('links the file name to the attachment in a new tab', () => {
    const { rowButton } = renderRow();

    const fileLink = within(rowButton)
      .getByTitle('quarterly-report.pdf')
      .closest('a');
    expect(fileLink?.getAttribute('href')).toBe('/attachment/att-1');
    expect(fileLink?.getAttribute('target')).toBe('_blank');
    expect(fileLink?.getAttribute('rel')).toContain('noopener');
  });

  it('links the page name to the page it is attached to', () => {
    const { rowButton } = renderRow();

    const pageLink = within(rowButton).getByRole('link', {
      name: 'Q3 summary',
    });
    expect(pageLink.getAttribute('href')).toContain(PAGE_ID);
  });

  it('selects the row when it is clicked outside its links', async () => {
    const { row, onSelect, rowButton } = renderRow();

    await userEvent.click(within(rowButton).getByText('budget'));

    expect(onSelect).toHaveBeenCalledExactlyOnceWith(row);
  });

  it.each([
    '{Enter}',
    ' ',
  ])('selects the row with %s while the row has focus', async (key) => {
    const { row, onSelect, rowButton } = renderRow();

    rowButton.focus();
    await userEvent.keyboard(key);

    expect(onSelect).toHaveBeenCalledExactlyOnceWith(row);
  });

  it('does not select the row when either link or an ancestor path segment is clicked', async () => {
    const { onSelect, rowButton } = renderRow();

    await userEvent.click(within(rowButton).getByTitle('quarterly-report.pdf'));
    await userEvent.click(
      within(rowButton).getByRole('link', { name: 'Q3 summary' }),
    );
    await userEvent.click(
      within(rowButton).getByRole('link', { name: 'Reports' }),
    );

    expect(onSelect).not.toHaveBeenCalled();
  });

  it('does not select the row when Enter is pressed on a focused link', async () => {
    const { onSelect, rowButton } = renderRow();

    within(rowButton).getByRole('link', { name: 'Q3 summary' }).focus();
    await userEvent.keyboard('{Enter}');
    within(rowButton).getByTitle('quarterly-report.pdf').closest('a')?.focus();
    await userEvent.keyboard('{Enter}');

    expect(onSelect).not.toHaveBeenCalled();
  });
});
