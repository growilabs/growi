// @vitest-environment happy-dom

import { act, renderHook, waitFor } from '@testing-library/react';
import { mock } from 'vitest-mock-extended';

import { apiv3Post } from '~/client/util/apiv3-client';

import { useAttachmentReextract } from './use-attachment-reextract';

vi.mock('~/client/util/apiv3-client', () => ({ apiv3Post: vi.fn() }));

type ApiResponse = Awaited<ReturnType<typeof apiv3Post>>;

const responseOf = (data: unknown): ApiResponse => {
  const response = mock<ApiResponse>();
  response.data = data;
  return response;
};

describe('useAttachmentReextract', () => {
  beforeEach(() => {
    vi.mocked(apiv3Post).mockReset();
  });

  it('posts to the reextract endpoint of the attachment and returns the outcome kind', async () => {
    vi.mocked(apiv3Post).mockResolvedValue(
      responseOf({ outcome: { kind: 'tooLarge' } }),
    );
    const { result } = renderHook(() => useAttachmentReextract());

    let returned:
      | Awaited<ReturnType<typeof result.current.trigger>>
      | undefined;
    await act(async () => {
      returned = await result.current.trigger('att1');
    });

    expect(apiv3Post).toHaveBeenCalledWith('/attachments/att1/reextract');
    expect(returned).toEqual({ ok: true, kind: 'tooLarge' });
  });

  it('resolves with the error code instead of rejecting when the request fails', async () => {
    vi.mocked(apiv3Post).mockRejectedValue([
      { code: 'notfound_or_forbidden', message: 'x' },
    ]);
    const { result } = renderHook(() => useAttachmentReextract());

    let returned:
      | Awaited<ReturnType<typeof result.current.trigger>>
      | undefined;
    await act(async () => {
      returned = await result.current.trigger('att1');
    });

    expect(returned).toEqual({ ok: false, code: 'notfound_or_forbidden' });
  });

  it('is running only while the request is in flight, also after a failure', async () => {
    let reject!: (reason: unknown) => void;
    vi.mocked(apiv3Post).mockReturnValue(
      new Promise<ApiResponse>((_res, rej) => {
        reject = rej;
      }),
    );
    const { result } = renderHook(() => useAttachmentReextract());
    expect(result.current.isMutating).toBe(false);

    let pending: Promise<unknown> | undefined;
    act(() => {
      pending = result.current.trigger('att1');
    });
    expect(result.current.isMutating).toBe(true);

    await act(async () => {
      reject([{ code: 'reextract_failed' }]);
      await pending;
    });
    await waitFor(() => expect(result.current.isMutating).toBe(false));
  });
});
