// @vitest-environment happy-dom

import type { ReactNode } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import { apiv3Get } from '~/client/util/apiv3-client';

import type { ExtractionFailureEntry } from '../../../interfaces/attachment-search';
import { AttachmentExtractionFailures } from './AttachmentExtractionFailures';

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: vi.fn(),
}));
// Render i18n keys verbatim so assertions target which message is shown, not its copy.
vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { id?: string; total?: number }) => {
      if (values?.id != null) return `${key}:${values.id}`;
      if (values?.total != null) return `${key}:${values.total}`;
      return key;
    },
  }),
}));

const K = 'attachment_full_text_search';

type ApiResponse = Awaited<ReturnType<typeof apiv3Get>>;

const responseOf = (data: unknown): ApiResponse => {
  const response = mock<ApiResponse>();
  response.data = data;
  return response;
};

// occurredAt arrives as an ISO string over JSON, although the type says Date
const jsonEntry = (overrides: Record<string, unknown> = {}) => ({
  attachmentId: 'att-1',
  pageId: 'page-1',
  fileName: 'report.pdf',
  fileFormat: 'pdf',
  fileSize: 2048,
  reasonCode: 'fileEncrypted' satisfies ExtractionFailureEntry['reasonCode'],
  message: 'password required',
  occurredAt: '2026-01-02T03:04:05.000Z',
  ...overrides,
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <SWRConfig
    value={{
      provider: () => new Map(),
      dedupingInterval: 0,
      shouldRetryOnError: false,
    }}
  >
    {children}
  </SWRConfig>
);

const renderSection = () =>
  render(<AttachmentExtractionFailures />, { wrapper });

describe('AttachmentExtractionFailures', () => {
  beforeEach(() => {
    vi.mocked(apiv3Get).mockReset();
  });

  it('asks for the latest 20 failures and shows the total', async () => {
    vi.mocked(apiv3Get).mockResolvedValueOnce(
      responseOf({ items: [jsonEntry()], total: 57 }),
    );
    renderSection();

    expect(await screen.findByText(`${K}.failures.total:57`)).not.toBeNull();
    expect(apiv3Get).toHaveBeenCalledWith('/admin/attachment-search/failures', {
      limit: 20,
    });
  });

  it('shows every column of a failure, the message, and a link to the page', async () => {
    vi.mocked(apiv3Get).mockResolvedValueOnce(
      responseOf({ items: [jsonEntry()], total: 1 }),
    );
    const { container } = renderSection();

    const row = (await screen.findByText('report.pdf')).closest('tr');
    if (row == null) throw new Error('row not found');
    const cells = within(row);

    expect(cells.getByText(`${K}.failures.attachment_id:att-1`)).not.toBeNull();
    expect(cells.getByText('pdf')).not.toBeNull();
    expect(cells.getByText('2.05 kB')).not.toBeNull();
    expect(cells.getByText(`${K}.failure_reason.fileEncrypted`)).not.toBeNull();
    expect(cells.getByText('password required')).not.toBeNull();
    expect(container.querySelector('time')?.getAttribute('datetime')).toBe(
      '2026-01-02T03:04:05.000Z',
    );
    expect(
      cells
        .getByRole('link', { name: `${K}.failures.page_link` })
        .getAttribute('href'),
    ).toBe('/page-1');
  });

  it('shows neither a message nor a page link when the entry has none', async () => {
    vi.mocked(apiv3Get).mockResolvedValueOnce(
      responseOf({
        items: [jsonEntry({ pageId: null, message: null })],
        total: 1,
      }),
    );
    renderSection();

    const row = (await screen.findByText('report.pdf')).closest('tr');
    if (row == null) throw new Error('row not found');

    expect(within(row).queryByRole('link')).toBeNull();
    expect(within(row).queryByText('password required')).toBeNull();
  });

  it('shows the empty state when there are no failures', async () => {
    vi.mocked(apiv3Get).mockResolvedValueOnce(
      responseOf({ items: [], total: 0 }),
    );
    renderSection();

    expect(await screen.findByText(`${K}.failures.empty`)).not.toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('refetches and shows the new data when refresh is pressed', async () => {
    const user = userEvent.setup();
    vi.mocked(apiv3Get)
      .mockResolvedValueOnce(responseOf({ items: [jsonEntry()], total: 1 }))
      .mockResolvedValueOnce(
        responseOf({
          items: [jsonEntry({ attachmentId: 'att-2', fileName: 'new.docx' })],
          total: 2,
        }),
      );
    renderSection();
    await screen.findByText('report.pdf');

    await user.click(
      screen.getByRole('button', { name: `${K}.failures.refresh` }),
    );

    expect(await screen.findByText('new.docx')).not.toBeNull();
    expect(screen.getByText(`${K}.failures.total:2`)).not.toBeNull();
    expect(apiv3Get).toHaveBeenCalledTimes(2);
  });

  it('shows the section heading', async () => {
    vi.mocked(apiv3Get).mockResolvedValueOnce(
      responseOf({ items: [], total: 0 }),
    );
    renderSection();

    expect(
      await screen.findByRole('heading', {
        name: `${K}.failures.title`,
        level: 4,
      }),
    ).not.toBeNull();
  });

  it('disables the refresh button while a refetch is in flight', async () => {
    const user = userEvent.setup();
    let resolveSecond: (value: ApiResponse) => void = () => {};
    vi.mocked(apiv3Get)
      .mockResolvedValueOnce(responseOf({ items: [jsonEntry()], total: 1 }))
      .mockReturnValueOnce(
        new Promise<ApiResponse>((resolve) => {
          resolveSecond = resolve;
        }),
      );
    renderSection();
    await screen.findByText('report.pdf');
    const button = screen.getByRole('button', {
      name: `${K}.failures.refresh`,
    });

    await user.click(button);
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(true));

    resolveSecond(responseOf({ items: [jsonEntry()], total: 1 }));
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  });

  it('shows the failure inside the section when the fetch fails', async () => {
    vi.mocked(apiv3Get).mockRejectedValueOnce([
      { code: 'internal_server_error' },
    ]);
    renderSection();

    expect(await screen.findByText(`${K}.failures.load_failed`)).not.toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('lets the admin refresh after the first load failed', async () => {
    const user = userEvent.setup();
    vi.mocked(apiv3Get)
      .mockRejectedValueOnce([{ code: 'internal_server_error' }])
      .mockResolvedValueOnce(responseOf({ items: [jsonEntry()], total: 1 }));
    renderSection();
    await screen.findByText(`${K}.failures.load_failed`);

    await user.click(
      screen.getByRole('button', { name: `${K}.failures.refresh` }),
    );

    expect(await screen.findByText('report.pdf')).not.toBeNull();
    expect(screen.queryByText(`${K}.failures.load_failed`)).toBeNull();
  });

  it('keeps the loaded table and shows the failure when a refresh fails', async () => {
    const user = userEvent.setup();
    vi.mocked(apiv3Get)
      .mockResolvedValueOnce(responseOf({ items: [jsonEntry()], total: 1 }))
      .mockRejectedValueOnce([{ code: 'internal_server_error' }]);
    renderSection();
    await screen.findByText('report.pdf');

    await user.click(
      screen.getByRole('button', { name: `${K}.failures.refresh` }),
    );

    expect(await screen.findByText(`${K}.failures.load_failed`)).not.toBeNull();
    expect(screen.getByText('report.pdf')).not.toBeNull();
  });
});
