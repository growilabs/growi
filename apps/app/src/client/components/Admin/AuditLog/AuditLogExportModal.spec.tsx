import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AuditLogExportModal } from './AuditLogExportModal';

const mockApiv3Post = vi.hoisted(() => vi.fn());

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Post: mockApiv3Post,
}));

vi.mock('~/client/util/toastr', () => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: { url?: string }) =>
      params?.url != null ? `${key} ${params.url}` : key,
  }),
}));

vi.mock('./AuditLogUsernameTypeahead', () => ({
  AuditLogUsernameTypeahead: () => null,
}));
vi.mock('./DateRangePicker', () => ({
  DateRangePicker: () => null,
}));

const URL_LABEL = 'audit_log_management.export_endpoints.label';
const REMOVE_LABEL = 'audit_log_management.export_endpoints.remove';

const renderModal = (
  props: { initialSelectedEndpoints?: string[] } = {},
  onClose = vi.fn(),
) => render(<AuditLogExportModal isOpen onClose={onClose} {...props} />);

const requestedFilters = () => mockApiv3Post.mock.calls[0][1].filters;

const clickExport = async () => {
  await userEvent.click(
    screen.getByRole('button', { name: /audit_log_management\.export$/ }),
  );
  await waitFor(() => expect(mockApiv3Post).toHaveBeenCalled());
};

describe('AuditLogExportModal endpoints', () => {
  beforeEach(() => {
    mockApiv3Post.mockReset();
    mockApiv3Post.mockResolvedValue({});
  });

  it('shows the inherited URLs and includes them in the export request', async () => {
    renderModal({ initialSelectedEndpoints: ['/_api/a', '/_api/b'] });

    expect(screen.getByText(URL_LABEL)).toBeInTheDocument();
    expect(screen.getByText('/_api/a')).toBeInTheDocument();
    expect(screen.getByText('/_api/b')).toBeInTheDocument();

    await clickExport();

    expect(requestedFilters().endpoints).toEqual(['/_api/a', '/_api/b']);
  });

  it('drops a removed URL from the export request without touching the parent', async () => {
    const onClose = vi.fn();
    renderModal({ initialSelectedEndpoints: ['/_api/a', '/_api/b'] }, onClose);

    await userEvent.click(
      screen.getByRole('button', { name: `${REMOVE_LABEL} /_api/a` }),
    );

    expect(screen.queryByText('/_api/a')).not.toBeInTheDocument();
    expect(screen.getByText('/_api/b')).toBeInTheDocument();

    await clickExport();

    expect(requestedFilters().endpoints).toEqual(['/_api/b']);
    // onClose is only invoked by the successful export itself, once
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('omits endpoints from the request once every URL is removed', async () => {
    renderModal({ initialSelectedEndpoints: ['/_api/a'] });

    await userEvent.click(
      screen.getByRole('button', { name: `${REMOVE_LABEL} /_api/a` }),
    );
    expect(screen.queryByText(URL_LABEL)).not.toBeInTheDocument();

    await clickExport();

    expect(requestedFilters()).not.toHaveProperty('endpoints');
  });

  it.each([
    ['omitted', undefined],
    ['empty', []],
  ])('shows no URL section and sends no endpoints when initial URLs are %s', async (_name, initial) => {
    renderModal({ initialSelectedEndpoints: initial });

    expect(screen.queryByText(URL_LABEL)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: new RegExp(REMOVE_LABEL) }),
    ).not.toBeInTheDocument();

    await clickExport();

    expect(requestedFilters()).not.toHaveProperty('endpoints');
  });
});
