// @vitest-environment happy-dom

import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import { apiv3Get, apiv3Put } from '~/client/util/apiv3-client';

import type { AttachmentSearchConfig } from '../../interfaces/attachment-search';
import { useSWRxAttachmentSearchConfig } from './use-swrx-attachment-search-config';

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: vi.fn(),
  apiv3Put: vi.fn(),
}));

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

const wrapper = ({ children }: { children: ReactNode }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    {children}
  </SWRConfig>
);

describe('useSWRxAttachmentSearchConfig', () => {
  beforeEach(() => {
    vi.mocked(apiv3Get).mockReset();
    vi.mocked(apiv3Put).mockReset();
  });

  it('returns the config including whether env vars pin it and whether the feature is enabled', async () => {
    vi.mocked(apiv3Get).mockResolvedValue(
      responseOf({
        config: configOf({
          useOnlyEnvVars: true,
          isAttachmentFullTextSearchEnabled: true,
        }),
      }),
    );

    const { result } = renderHook(() => useSWRxAttachmentSearchConfig(), {
      wrapper,
    });

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(apiv3Get).toHaveBeenCalledWith('/admin/attachment-search/config');
    expect(result.current.data?.useOnlyEnvVars).toBe(true);
    expect(result.current.data?.isAttachmentFullTextSearchEnabled).toBe(true);
  });

  it('puts the body and then shows the re-fetched config', async () => {
    vi.mocked(apiv3Get)
      .mockResolvedValueOnce(responseOf({ config: configOf() }))
      .mockResolvedValue(
        responseOf({
          config: configOf({
            extractorUri: 'http://extractor:3004',
            isAttachmentFullTextSearchEnabled: true,
          }),
        }),
      );
    vi.mocked(apiv3Put).mockResolvedValue(responseOf({ config: configOf() }));
    const { result } = renderHook(() => useSWRxAttachmentSearchConfig(), {
      wrapper,
    });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data?.isAttachmentFullTextSearchEnabled).toBe(false);

    await act(async () => {
      await result.current.update({ extractorUri: 'http://extractor:3004' });
    });

    expect(apiv3Put).toHaveBeenCalledWith('/admin/attachment-search/config', {
      extractorUri: 'http://extractor:3004',
    });
    await waitFor(() =>
      expect(result.current.data?.isAttachmentFullTextSearchEnabled).toBe(true),
    );
    expect(result.current.data?.extractorUri).toBe('http://extractor:3004');
  });

  it('rejects update with the server error and keeps the config when the save is refused', async () => {
    const lockedError = [{ code: 'config_locked_by_env_vars', message: 'x' }];
    vi.mocked(apiv3Get).mockResolvedValue(
      responseOf({ config: configOf({ useOnlyEnvVars: true }) }),
    );
    vi.mocked(apiv3Put).mockRejectedValue(lockedError);
    const { result } = renderHook(() => useSWRxAttachmentSearchConfig(), {
      wrapper,
    });
    await waitFor(() => expect(result.current.data).toBeDefined());

    await expect(result.current.update({ timeoutMs: 2000 })).rejects.toBe(
      lockedError,
    );
    expect(result.current.data?.useOnlyEnvVars).toBe(true);
  });

  it('re-fetches the config after a refused save so a newly pinned config shows', async () => {
    const lockedError = [{ code: 'config_locked_by_env_vars', message: 'x' }];
    vi.mocked(apiv3Get)
      .mockResolvedValueOnce(responseOf({ config: configOf() }))
      .mockResolvedValue(
        responseOf({ config: configOf({ useOnlyEnvVars: true }) }),
      );
    vi.mocked(apiv3Put).mockRejectedValue(lockedError);
    const { result } = renderHook(() => useSWRxAttachmentSearchConfig(), {
      wrapper,
    });
    await waitFor(() => expect(result.current.data).toBeDefined());

    await act(async () => {
      await expect(result.current.update({ timeoutMs: 2000 })).rejects.toBe(
        lockedError,
      );
    });

    await waitFor(() => expect(result.current.data?.useOnlyEnvVars).toBe(true));
  });

  it('returns a fetch failure as error', async () => {
    const failure = [{ code: 'internal_server_error', message: 'x' }];
    vi.mocked(apiv3Get).mockRejectedValue(failure);

    const { result } = renderHook(() => useSWRxAttachmentSearchConfig(), {
      wrapper,
    });

    await waitFor(() => expect(result.current.error).toBe(failure));
    expect(result.current.data).toBeUndefined();
  });
});
