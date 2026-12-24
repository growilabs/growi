// @vitest-environment happy-dom

import type { ReactNode } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import { apiv3Get, apiv3Put } from '~/client/util/apiv3-client';
import { toastError, toastSuccess } from '~/client/util/toastr';

import type { AttachmentSearchConfig } from '../../../interfaces/attachment-search';
import { AttachmentSearchSettings } from './AttachmentSearchSettings';

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: vi.fn(),
  apiv3Put: vi.fn(),
}));
vi.mock('~/client/util/toastr', () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));
// Render i18n keys verbatim so assertions target which message is shown, not its copy.
// A `mib` value is appended so the MiB conversion can be asserted.
vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { mib?: string }) =>
      values?.mib != null ? `${key}:${values.mib}` : key,
  }),
}));

const K = 'attachment_full_text_search';

type ApiResponse = Awaited<ReturnType<typeof apiv3Get>>;

const responseOf = (data: unknown): ApiResponse => {
  const response = mock<ApiResponse>();
  response.data = data;
  return response;
};

const configOf = (
  overrides: Partial<AttachmentSearchConfig> = {},
): AttachmentSearchConfig => ({
  extractorUri: null,
  hasExtractorToken: false,
  timeoutMs: 90000,
  maxFileSizeBytes: 52428800,
  isAttachmentFullTextSearchEnabled: false,
  requiresReindex: false,
  useOnlyEnvVars: false,
  ...overrides,
});

const getResponses = (...configs: (AttachmentSearchConfig | Error)[]): void => {
  const get = vi.mocked(apiv3Get);
  for (const config of configs) {
    if (config instanceof Error) {
      get.mockRejectedValueOnce([{ code: 'internal_server_error' }]);
    } else {
      get.mockResolvedValueOnce(responseOf({ config }));
    }
  }
};

// Error retries are off so that a failed fetch does not trigger an extra GET
// that would consume the next queued response.
const wrapper = ({ children }: { children: ReactNode }) => (
  <SWRConfig
    value={{
      provider: () => new Map(),
      dedupingInterval: 0,
      focusThrottleInterval: 0,
      shouldRetryOnError: false,
    }}
  >
    {children}
  </SWRConfig>
);

const renderSettings = () =>
  render(<AttachmentSearchSettings rebuildSectionHref="#rebuild" />, {
    wrapper,
  });

const saveButton = () => screen.queryByRole('button', { name: `${K}.save` });
const getSaveButton = () => screen.getByRole('button', { name: `${K}.save` });

const confirmInDialog = async (
  user: ReturnType<typeof userEvent.setup>,
): Promise<void> => {
  const dialog = await screen.findByRole('dialog');
  await user.click(
    within(dialog).getByRole('button', { name: `${K}.delete_token` }),
  );
};

const lastPutBody = (): unknown => vi.mocked(apiv3Put).mock.lastCall?.[1];

describe('AttachmentSearchSettings', () => {
  beforeEach(() => {
    vi.mocked(apiv3Get).mockReset();
    vi.mocked(apiv3Put).mockReset();
    vi.mocked(apiv3Put).mockResolvedValue(responseOf({}));
    vi.mocked(toastError).mockReset();
    vi.mocked(toastSuccess).mockReset();
  });

  describe('when the settings are pinned by environment variables', () => {
    it('shows the four values read-only, says so, and offers neither save nor token delete', async () => {
      getResponses(
        configOf({
          useOnlyEnvVars: true,
          extractorUri: 'http://extractor:3004',
          hasExtractorToken: true,
          timeoutMs: 30000,
          maxFileSizeBytes: 1048576,
          isAttachmentFullTextSearchEnabled: true,
        }),
      );

      renderSettings();

      expect(
        await screen.findByText(`${K}.managed_by_env_vars`),
      ).toBeInTheDocument();
      const uri = screen.getByLabelText(`${K}.extractor_uri`);
      expect(uri).toHaveValue('http://extractor:3004');
      expect(uri).toBeDisabled();
      expect(screen.getByLabelText(`${K}.timeout_ms`)).toHaveValue('30000');
      expect(screen.getByLabelText(`${K}.timeout_ms`)).toBeDisabled();
      expect(screen.getByLabelText(`${K}.max_file_size_bytes`)).toHaveValue(
        '1048576',
      );
      expect(screen.getByLabelText(`${K}.max_file_size_bytes`)).toBeDisabled();
      expect(screen.getByText(`${K}.token_set`)).toBeInTheDocument();
      expect(saveButton()).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: `${K}.delete_token` }),
      ).not.toBeInTheDocument();
    });
  });

  describe('when the settings are editable', () => {
    it('shows field errors and keeps save disabled while the input is invalid', async () => {
      const user = userEvent.setup();
      getResponses(configOf());
      renderSettings();
      const uri = await screen.findByLabelText(`${K}.extractor_uri`);
      expect(saveButton()).toBeEnabled();

      await user.type(uri, 'ftp://extractor');
      const timeout = screen.getByLabelText(`${K}.timeout_ms`);
      await user.clear(timeout);
      await user.type(timeout, '999');

      expect(screen.getByText(`${K}.validation.invalid_uri`)).toBeVisible();
      expect(screen.getByText(`${K}.validation.out_of_range`)).toBeVisible();
      expect(saveButton()).toBeDisabled();

      await user.clear(uri);
      await user.clear(timeout);
      await user.type(timeout, '1000');
      expect(saveButton()).toBeEnabled();
    });

    it('shows the maximum file size in MiB next to the bytes as it is typed', async () => {
      const user = userEvent.setup();
      getResponses(configOf({ maxFileSizeBytes: 52428800 }));
      renderSettings();
      const size = await screen.findByLabelText(`${K}.max_file_size_bytes`);
      expect(screen.getByText(`${K}.max_file_size_in_mib:50`)).toBeVisible();
      expect(
        screen.getByText(`${K}.max_file_size_bytes_help:500`),
      ).toBeVisible();

      await user.clear(size);
      await user.type(size, '1572864');

      expect(screen.getByText(`${K}.max_file_size_in_mib:1.5`)).toBeVisible();
    });

    it('shows the values another admin saved once revalidation on focus delivers them', async () => {
      getResponses(
        configOf({
          extractorUri: 'http://old:3004',
          maxFileSizeBytes: 1048576,
        }),
        configOf({
          extractorUri: 'http://new:3004',
          maxFileSizeBytes: 2097152,
        }),
      );
      renderSettings();
      expect(await screen.findByLabelText(`${K}.extractor_uri`)).toHaveValue(
        'http://old:3004',
      );

      act(() => {
        window.dispatchEvent(new Event('focus'));
      });

      await waitFor(() =>
        expect(screen.getByLabelText(`${K}.extractor_uri`)).toHaveValue(
          'http://new:3004',
        ),
      );
      expect(screen.getByLabelText(`${K}.max_file_size_bytes`)).toHaveValue(
        '2097152',
      );
    });

    it('keeps the typed values when revalidation on focus returns the same settings', async () => {
      const user = userEvent.setup();
      getResponses(configOf(), configOf());
      renderSettings();
      const uri = await screen.findByLabelText(`${K}.extractor_uri`);
      await user.clear(uri);
      await user.type(uri, 'http://typed:3004');

      act(() => {
        window.dispatchEvent(new Event('focus'));
      });

      await waitFor(() => expect(vi.mocked(apiv3Get)).toHaveBeenCalledTimes(2));
      expect(screen.getByLabelText(`${K}.extractor_uri`)).toHaveValue(
        'http://typed:3004',
      );
    });

    it('shows a 400 invalid_extractor_uri as an error on the URI field until the URI is changed', async () => {
      const user = userEvent.setup();
      getResponses(configOf(), configOf());
      vi.mocked(apiv3Put).mockRejectedValueOnce([
        { code: 'invalid_extractor_uri' },
      ]);
      renderSettings();
      const uri = await screen.findByLabelText(`${K}.extractor_uri`);
      await user.type(uri, 'http://169.254.169.254');

      await user.click(getSaveButton());

      expect(
        await screen.findByText(`${K}.validation.invalid_uri`),
      ).toBeVisible();
      expect(saveButton()).toBeDisabled();

      await user.clear(uri);
      await user.type(uri, 'http://extractor:3004');
      expect(
        screen.queryByText(`${K}.validation.invalid_uri`),
      ).not.toBeInTheDocument();
      expect(saveButton()).toBeEnabled();
    });

    it('does not send the token when the token input is empty', async () => {
      const user = userEvent.setup();
      getResponses(configOf({ hasExtractorToken: true }), configOf());
      renderSettings();
      const timeout = await screen.findByLabelText(`${K}.timeout_ms`);
      await user.clear(timeout);
      await user.type(timeout, '2000');

      await user.click(getSaveButton());

      await waitFor(() => expect(apiv3Put).toHaveBeenCalledTimes(1));
      expect(lastPutBody()).toEqual({
        extractorUri: null,
        timeoutMs: 2000,
        maxFileSizeBytes: 52428800,
      });
      expect(toastSuccess).toHaveBeenCalledWith(`${K}.saved`);
    });

    it('sends the typed token and does not show its value afterwards', async () => {
      const user = userEvent.setup();
      getResponses(configOf(), configOf({ hasExtractorToken: true }));
      renderSettings();
      const token = await screen.findByLabelText(`${K}.extractor_token`);
      expect(screen.getByText(`${K}.token_not_set`)).toBeInTheDocument();
      await user.type(token, 'secret-token');

      await user.click(getSaveButton());

      await waitFor(() =>
        expect(lastPutBody()).toMatchObject({ extractorToken: 'secret-token' }),
      );
      expect(await screen.findByText(`${K}.token_set`)).toBeInTheDocument();
      expect(token).toHaveValue('');
    });

    it('says nothing was saved on 409 config_locked_by_env_vars and switches to read-only', async () => {
      const user = userEvent.setup();
      getResponses(
        configOf(),
        configOf({ useOnlyEnvVars: true, extractorUri: 'http://env:3004' }),
      );
      vi.mocked(apiv3Put).mockRejectedValueOnce([
        { code: 'config_locked_by_env_vars' },
      ]);
      renderSettings();
      await screen.findByLabelText(`${K}.extractor_uri`);

      await user.click(getSaveButton());

      expect(
        await screen.findByText(`${K}.managed_by_env_vars`),
      ).toBeInTheDocument();
      expect(toastError).toHaveBeenCalledWith(`${K}.config_locked_by_env_vars`);
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(saveButton()).not.toBeInTheDocument();
      expect(screen.getByLabelText(`${K}.extractor_uri`)).toHaveValue(
        'http://env:3004',
      );
    });

    it('deletes the token only after confirmation', async () => {
      const user = userEvent.setup();
      getResponses(
        configOf({ hasExtractorToken: true }),
        configOf({ hasExtractorToken: false }),
      );
      renderSettings();

      await user.click(
        await screen.findByRole('button', { name: `${K}.delete_token` }),
      );
      expect(
        await screen.findByText(`${K}.delete_token_confirm`),
      ).toBeInTheDocument();
      expect(apiv3Put).not.toHaveBeenCalled();

      await confirmInDialog(user);

      await waitFor(() =>
        expect(lastPutBody()).toEqual({ extractorToken: null }),
      );
      expect(toastSuccess).toHaveBeenCalledWith(`${K}.token_deleted`);
      expect(await screen.findByText(`${K}.token_not_set`)).toBeInTheDocument();
    });
  });

  describe('reindex guidance', () => {
    const guidance = () => screen.queryByText(`${K}.reindex_guidance`);

    it('appears when the URI is saved first and the token later', async () => {
      const user = userEvent.setup();
      getResponses(
        configOf(),
        configOf({ extractorUri: 'http://extractor:3004' }),
        configOf({
          extractorUri: 'http://extractor:3004',
          hasExtractorToken: true,
          isAttachmentFullTextSearchEnabled: true,
        }),
      );
      renderSettings();
      await user.type(
        await screen.findByLabelText(`${K}.extractor_uri`),
        'http://extractor:3004',
      );

      await user.click(getSaveButton());
      await waitFor(() => expect(apiv3Get).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
      expect(guidance()).not.toBeInTheDocument();

      await user.type(screen.getByLabelText(`${K}.extractor_token`), 'token');
      await user.click(getSaveButton());

      expect(
        await screen.findByText(`${K}.reindex_guidance`),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: `${K}.reindex_guidance_action` }),
      ).toHaveAttribute('href', '#rebuild');
    });

    it('appears once a later refetch succeeds even if the refetch right after the save failed', async () => {
      const user = userEvent.setup();
      getResponses(
        configOf({ extractorUri: 'http://extractor:3004' }),
        new Error('refetch failed'),
        configOf({
          extractorUri: 'http://extractor:3004',
          hasExtractorToken: true,
          isAttachmentFullTextSearchEnabled: true,
        }),
      );
      renderSettings();
      await user.type(
        await screen.findByLabelText(`${K}.extractor_token`),
        'token',
      );

      await user.click(getSaveButton());
      await waitFor(() => expect(apiv3Get).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
      expect(guidance()).not.toBeInTheDocument();
      // The form stays usable after the failed refetch
      expect(saveButton()).toBeInTheDocument();

      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });

      expect(
        await screen.findByText(`${K}.reindex_guidance`),
      ).toBeInTheDocument();
    });

    it('disappears when the token is deleted', async () => {
      const user = userEvent.setup();
      const enabled = configOf({
        extractorUri: 'http://extractor:3004',
        hasExtractorToken: true,
        isAttachmentFullTextSearchEnabled: true,
      });
      getResponses(
        configOf({ extractorUri: 'http://extractor:3004' }),
        enabled,
        configOf({ extractorUri: 'http://extractor:3004' }),
      );
      renderSettings();
      await user.type(
        await screen.findByLabelText(`${K}.extractor_token`),
        'token',
      );
      await user.click(getSaveButton());
      expect(
        await screen.findByText(`${K}.reindex_guidance`),
      ).toBeInTheDocument();

      await user.click(
        screen.getByRole('button', { name: `${K}.delete_token` }),
      );
      await confirmInDialog(user);

      await waitFor(() => expect(guidance()).not.toBeInTheDocument());
      expect(lastPutBody()).toEqual({ extractorToken: null });
    });
  });

  it('shows a fetch failure inside the section', async () => {
    getResponses(new Error('fetch failed'));

    renderSettings();

    expect(await screen.findByText(`${K}.load_failed`)).toBeInTheDocument();
    expect(saveButton()).not.toBeInTheDocument();
  });
});
