// @vitest-environment happy-dom

import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import { apiv3Get } from '~/client/util/apiv3-client';

import { useSWRxAttachmentExtractionFailures } from './use-swrx-attachment-extraction-failures';

vi.mock('~/client/util/apiv3-client', () => ({ apiv3Get: vi.fn() }));

type ApiResponse = Awaited<ReturnType<typeof apiv3Get>>;

const responseOf = (data: unknown): ApiResponse => {
  const response = mock<ApiResponse>();
  response.data = data;
  return response;
};

const wrapper = ({ children }: { children: ReactNode }) => (
  <SWRConfig
    value={{
      provider: () => new Map(),
      dedupingInterval: 0,
      focusThrottleInterval: 0,
    }}
  >
    {children}
  </SWRConfig>
);

describe('useSWRxAttachmentExtractionFailures', () => {
  beforeEach(() => {
    vi.mocked(apiv3Get).mockReset();
  });

  it('returns the recent items and the total, requesting the given limit', async () => {
    const items = [{ attachmentId: 'a1', fileName: 'a.pdf' }];
    vi.mocked(apiv3Get).mockResolvedValue(responseOf({ items, total: 37 }));

    const { result } = renderHook(
      () => useSWRxAttachmentExtractionFailures(20),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(apiv3Get).toHaveBeenCalledWith('/admin/attachment-search/failures', {
      limit: 20,
    });
    expect(result.current.data).toEqual({ items, total: 37 });
  });

  it('returns a fetch failure as error', async () => {
    const failure = [{ code: 'internal_server_error', message: 'x' }];
    vi.mocked(apiv3Get).mockRejectedValue(failure);

    const { result } = renderHook(
      () => useSWRxAttachmentExtractionFailures(20),
      { wrapper },
    );

    await waitFor(() => expect(result.current.error).toBe(failure));
  });

  it('does not re-fetch when the window regains focus', async () => {
    vi.mocked(apiv3Get).mockResolvedValue(responseOf({ items: [], total: 0 }));
    const { result } = renderHook(
      () => useSWRxAttachmentExtractionFailures(20),
      { wrapper },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(apiv3Get).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(apiv3Get).toHaveBeenCalledTimes(1);
  });
});
