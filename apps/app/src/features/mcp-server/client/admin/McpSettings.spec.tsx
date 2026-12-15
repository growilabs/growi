// @vitest-environment happy-dom

import type { ReactNode } from 'react';
import { createElement } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';

import adminEn from '../../../../../public/static/locales/en_US/admin.json';
import commonsEn from '../../../../../public/static/locales/en_US/commons.json';

const mocks = vi.hoisted(() => ({
  apiv3Get: vi.fn(),
  apiv3Put: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  siteUrl: { value: 'https://wiki.example.com' as string | undefined },
}));

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: mocks.apiv3Get,
  apiv3Put: mocks.apiv3Put,
}));

vi.mock('~/client/util/toastr', () => ({
  toastError: mocks.toastError,
  toastSuccess: mocks.toastSuccess,
}));

vi.mock('~/states/global', () => ({
  useSiteUrl: () => mocks.siteUrl.value,
}));

// Resolve keys against the shipped en_US resources so assertions read as user-visible text
// and a missing key fails the test.
const resolve = (resources: unknown, key: string): string | undefined => {
  let cursor: unknown = resources;
  for (const part of key.split('.')) {
    if (cursor == null || typeof cursor !== 'object' || !(part in cursor)) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return typeof cursor === 'string' ? cursor : undefined;
};

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { ns?: string }) =>
      resolve(options?.ns === 'commons' ? commonsEn : adminEn, key) ?? key,
    i18n: { language: 'en_US' },
  }),
}));

import { McpSettings } from './McpSettings';

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    SWRConfig,
    { value: { dedupingInterval: 0, provider: () => new Map() } },
    children,
  );

const renderSection = () => render(<McpSettings />, { wrapper });

const text = (key: string): string => {
  const value = resolve(adminEn, key);
  if (value == null) throw new Error(`missing en_US key: ${key}`);
  return value;
};

const mockSaved = (mcpEnabled: boolean) => {
  mocks.apiv3Get.mockResolvedValue({ data: { mcpEnabled } });
};

describe('McpSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.siteUrl.value = 'https://wiki.example.com';
    mocks.apiv3Put.mockResolvedValue({ data: { mcpEnabled: true } });
  });

  it('shows the saved enabled state on the switch', async () => {
    mockSaved(true);
    renderSection();

    expect(await screen.findByRole('switch')).toBeChecked();
  });

  it('shows the saved disabled state on the switch', async () => {
    mockSaved(false);
    renderSection();

    expect(await screen.findByRole('switch')).not.toBeChecked();
  });

  it('shows the endpoint URL with a copy button when the saved value is enabled', async () => {
    mockSaved(true);
    renderSection();

    const urlField = await screen.findByDisplayValue(
      'https://wiki.example.com/_api/v3/mcp',
    );
    expect(urlField).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: text('mcp_settings.copy_button') }),
    ).toBeInTheDocument();
  });

  it('builds the URL without a doubled slash when the site URL ends with one', async () => {
    mocks.siteUrl.value = 'https://wiki.example.com/';
    mockSaved(true);
    renderSection();

    expect(
      await screen.findByDisplayValue('https://wiki.example.com/_api/v3/mcp'),
    ).toBeInTheDocument();
  });

  it('copies the endpoint URL to the clipboard', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    mockSaved(true);
    renderSection();

    await user.click(
      await screen.findByRole('button', {
        name: text('mcp_settings.copy_button'),
      }),
    );

    expect(writeText).toHaveBeenCalledWith(
      'https://wiki.example.com/_api/v3/mcp',
    );
  });

  it('shows the URL with a copy button and a not-reachable note while the saved value is disabled', async () => {
    mockSaved(false);
    renderSection();

    expect(
      await screen.findByDisplayValue('https://wiki.example.com/_api/v3/mcp'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: text('mcp_settings.copy_button') }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(text('mcp_settings.disabled_note')),
    ).toBeInTheDocument();
  });

  it('does not show the not-reachable note while the saved value is enabled', async () => {
    mockSaved(true);
    renderSection();
    await screen.findByRole('switch');

    expect(
      screen.queryByText(text('mcp_settings.disabled_note')),
    ).not.toBeInTheDocument();
  });

  it('keeps the not-reachable note until the turned-on draft is saved', async () => {
    const user = userEvent.setup();
    mockSaved(false);
    renderSection();

    await user.click(await screen.findByRole('switch'));

    expect(screen.getByRole('switch')).toBeChecked();
    expect(
      screen.getByText(text('mcp_settings.disabled_note')),
    ).toBeInTheDocument();
  });

  it.each([
    true,
    false,
  ])('warns with a link to the app settings and keeps the switch usable when the site URL is unset (saved enabled=%s)', async (saved) => {
    mocks.siteUrl.value = undefined;
    mockSaved(saved);
    renderSection();

    const toggle = await screen.findByRole('switch');
    expect(
      screen.getByText(text('mcp_settings.site_url_warning')),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /App Settings/ })).toHaveAttribute(
      'href',
      '/admin/app',
    );
    expect(toggle).toBeEnabled();
    expect(screen.queryByDisplayValue(/_api\/v3\/mcp/)).not.toBeInTheDocument();
  });

  it('does not show the site URL warning when the site URL is set', async () => {
    mockSaved(true);
    renderSection();
    await screen.findByRole('switch');

    expect(
      screen.queryByText(text('mcp_settings.site_url_warning')),
    ).not.toBeInTheDocument();
  });

  it('sends the toggled value on update, then shows the result and a success toast', async () => {
    const user = userEvent.setup();
    mocks.apiv3Get
      .mockResolvedValueOnce({ data: { mcpEnabled: false } })
      .mockResolvedValue({ data: { mcpEnabled: true } });
    renderSection();

    await user.click(await screen.findByRole('switch'));
    await user.click(
      screen.getByRole('button', { name: text('mcp_settings.update') }),
    );

    await waitFor(() =>
      expect(mocks.apiv3Put).toHaveBeenCalledWith('/mcp-settings', {
        mcpEnabled: true,
      }),
    );
    expect(
      await screen.findByDisplayValue('https://wiki.example.com/_api/v3/mcp'),
    ).toBeInTheDocument();
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      text('mcp_settings.save_success'),
    );
  });

  it('enables Update only while the draft differs from the saved value', async () => {
    const user = userEvent.setup();
    mockSaved(false);
    renderSection();

    const update = () =>
      screen.getByRole('button', { name: text('mcp_settings.update') });
    const toggle = await screen.findByRole('switch');
    expect(update()).toBeDisabled();

    await user.click(toggle);
    expect(update()).toBeEnabled();

    await user.click(toggle);
    expect(update()).toBeDisabled();
  });

  it('shows an error and keeps the saved state and the draft when saving fails', async () => {
    const user = userEvent.setup();
    const failure = [new Error('boom')];
    mocks.apiv3Put.mockRejectedValue(failure);
    mockSaved(false);
    renderSection();

    await user.click(await screen.findByRole('switch'));
    await user.click(
      screen.getByRole('button', { name: text('mcp_settings.update') }),
    );

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(failure));
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(screen.getByRole('switch')).toBeChecked();
    // The saved value is still disabled, so the note stays.
    expect(
      screen.getByText(text('mcp_settings.disabled_note')),
    ).toBeInTheDocument();
  });

  describe('when the setting cannot be loaded', () => {
    it('shows the section with an error instead of rendering nothing', async () => {
      mocks.apiv3Get.mockRejectedValue(new Error('network down'));

      renderSection();

      expect(
        await screen.findByText(text('mcp_settings.load_failed')),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { name: text('mcp_settings.heading') }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    });

    it('loads the setting again when retry is pressed', async () => {
      mocks.apiv3Get.mockRejectedValueOnce(new Error('network down'));
      mocks.apiv3Get.mockResolvedValue({ data: { mcpEnabled: true } });
      renderSection();

      await userEvent.click(
        await screen.findByRole('button', {
          name: text('mcp_settings.retry'),
        }),
      );

      expect(await screen.findByRole('switch')).toBeChecked();
      expect(
        screen.queryByText(text('mcp_settings.load_failed')),
      ).not.toBeInTheDocument();
    });
  });
});
