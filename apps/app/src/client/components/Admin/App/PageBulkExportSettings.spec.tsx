import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18next, { type TOptions } from 'i18next';

import PageBulkExportSettings from './PageBulkExportSettings';

const mocks = vi.hoisted(() => ({
  apiv3Put: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  mutate: vi.fn(),
  data: {} as Record<string, unknown>,
}));

const FIXED_BY_ENV_VAR_KEY = 'admin:app_setting.fixed_by_env_var';

// A real i18next instance configured like the app (escapeValue: false is the
// next-i18next default) so that interpolation behaves as in production.
const i18n = i18next.createInstance();
await i18n.init({
  lng: 'en',
  keySeparator: false,
  resources: {
    en: {
      admin: {
        'app_setting.fixed_by_env_var':
          'This is fixed by the env var <code>{{envKey}}={{envVar}}</code>.',
      },
    },
  },
  interpolation: { escapeValue: false },
});

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: TOptions) =>
      key === FIXED_BY_ENV_VAR_KEY ? i18n.t(key, options) : key,
  }),
}));

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Put: mocks.apiv3Put,
}));

vi.mock('~/client/util/toastr', () => ({
  toastError: mocks.toastError,
  toastSuccess: mocks.toastSuccess,
}));

vi.mock('~/stores/admin/app-settings', () => ({
  useSWRxAppSettings: () => ({
    data: mocks.data,
    error: undefined,
    mutate: mocks.mutate,
  }),
}));

const setSettings = (overrides: Record<string, unknown>) => {
  mocks.data = {
    isBulkExportPagesEnabled: true,
    envIsBulkExportPagesEnabled: true,
    bulkExportDownloadExpirationSeconds: 86400,
    useOnlyEnvVarsForIsBulkExportPagesEnabled: false,
    bulkExportExternalImageAllowedHosts: [],
    useOnlyEnvVarsForBulkExportExternalImageAllowedHosts: false,
    ...overrides,
  };
};

const clickUpdate = () => {
  fireEvent.click(screen.getByRole('button', { name: 'commons:Update' }));
};

describe('PageBulkExportSettings external image allowed hosts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.apiv3Put.mockResolvedValue({});
  });

  it('shows the saved hosts one per line', () => {
    setSettings({
      bulkExportExternalImageAllowedHosts: [
        'a.example.com',
        '*.cdn.example.net',
      ],
    });
    render(<PageBulkExportSettings />);

    expect(screen.getByRole('textbox')).toHaveValue(
      'a.example.com\n*.cdn.example.net',
    );
  });

  it('sends the hosts with whitespace trimmed and blank lines dropped', async () => {
    setSettings({});
    render(<PageBulkExportSettings />);

    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '  a.example.com  \n\n   \n*.cdn.example.net\n' },
    });
    clickUpdate();

    await waitFor(() => expect(mocks.apiv3Put).toHaveBeenCalledTimes(1));
    expect(mocks.apiv3Put).toHaveBeenCalledWith(
      '/app-settings/page-bulk-export-settings',
      expect.objectContaining({
        isBulkExportPagesEnabled: true,
        bulkExportDownloadExpirationSeconds: 86400,
        externalImageAllowedHosts: ['a.example.com', '*.cdn.example.net'],
      }),
    );
  });

  it('disables the input and omits the hosts from the payload when fixed by env var', async () => {
    setSettings({
      bulkExportExternalImageAllowedHosts: ['a.example.com'],
      useOnlyEnvVarsForBulkExportExternalImageAllowedHosts: true,
    });
    render(<PageBulkExportSettings />);

    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(
      screen.getByText(
        'BULK_EXPORT_EXTERNAL_IMAGE_ALLOWED_HOSTS=["a.example.com"]',
      ),
    ).toBeInTheDocument();

    clickUpdate();

    await waitFor(() => expect(mocks.apiv3Put).toHaveBeenCalledTimes(1));
    const payload = mocks.apiv3Put.mock.calls[0][1];
    expect(payload).not.toHaveProperty('externalImageAllowedHosts');
    expect(payload).toMatchObject({
      isBulkExportPagesEnabled: true,
      bulkExportDownloadExpirationSeconds: 86400,
    });
  });

  it('renders markup in the env var value as literal text, not as HTML', () => {
    const malicious = '<img src=x onerror=alert(1)>';
    setSettings({
      bulkExportExternalImageAllowedHosts: [malicious],
      useOnlyEnvVarsForBulkExportExternalImageAllowedHosts: true,
    });
    const { container } = render(<PageBulkExportSettings />);

    expect(container.querySelector('img')).toBeNull();
    expect(
      screen.getByText(
        `BULK_EXPORT_EXTERNAL_IMAGE_ALLOWED_HOSTS=${JSON.stringify([malicious])}`,
      ),
    ).toBeInTheDocument();
  });

  it('shows every error message of a 400 response as a toast', async () => {
    setSettings({});
    const errors = [
      new Error('Invalid entries: foo/bar'),
      new Error('Too many entries'),
    ];
    mocks.apiv3Put.mockRejectedValue(errors);
    render(<PageBulkExportSettings />);

    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'foo/bar' },
    });
    clickUpdate();

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(errors));
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });
});
