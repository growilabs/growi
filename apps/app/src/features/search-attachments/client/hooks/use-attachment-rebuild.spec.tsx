// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import { mock } from 'vitest-mock-extended';

import { apiv3Put } from '~/client/util/apiv3-client';
import { toastError, toastSuccess, toastWarning } from '~/client/util/toastr';
import { SocketEventName } from '~/interfaces/websocket';

import { useAttachmentRebuild } from './use-attachment-rebuild';

const useAdminSocket = vi.hoisted(() => vi.fn());

vi.mock('~/client/util/apiv3-client', () => ({ apiv3Put: vi.fn() }));
vi.mock('~/client/util/toastr', () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
}));
vi.mock('~/features/admin/states/socket-io', () => ({ useAdminSocket }));
// Render i18n keys verbatim so assertions target which message is shown, not its copy.
vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));

type ApiResponse = Awaited<ReturnType<typeof apiv3Put>>;
type Listener = (payload: unknown) => void;

const createSocket = () => {
  const listeners = new Map<string, Set<Listener>>();
  const socket = mock<Socket>();
  // socket.io's on()/off() are heavily overloaded; a capturing implementation
  // cannot be expressed through those overload types, so cast these functions.
  socket.on.mockImplementation(((event: string, listener: Listener) => {
    const set = listeners.get(event) ?? new Set<Listener>();
    set.add(listener);
    listeners.set(event, set);
    return socket;
  }) as unknown as typeof socket.on);
  socket.off.mockImplementation(((event: string, listener: Listener) => {
    listeners.get(event)?.delete(listener);
    return socket;
  }) as unknown as typeof socket.off);

  const emit = (event: string, payload?: unknown) => {
    act(() => {
      for (const listener of listeners.get(event) ?? []) {
        listener(payload);
      }
    });
  };
  const listenerCount = () =>
    [...listeners.values()].reduce((sum, set) => sum + set.size, 0);

  return { socket, emit, listenerCount };
};

const REQUESTED = 'rebuild requested';

describe('useAttachmentRebuild', () => {
  let socketHarness: ReturnType<typeof createSocket>;

  beforeEach(() => {
    vi.mocked(apiv3Put).mockReset();
    vi.mocked(toastError).mockReset();
    vi.mocked(toastSuccess).mockReset();
    vi.mocked(toastWarning).mockReset();
    vi.mocked(apiv3Put).mockResolvedValue(mock<ApiResponse>());
    socketHarness = createSocket();
    useAdminSocket.mockReturnValue(socketHarness.socket);
  });

  const renderStarted = async () => {
    const hook = renderHook(() => useAttachmentRebuild());
    await act(async () => {
      await hook.result.current.start(REQUESTED);
    });
    return hook;
  };

  it('is idle and not running before anything happens', () => {
    const { result } = renderHook(() => useAttachmentRebuild());

    expect(result.current.state).toEqual({ phase: 'idle' });
    expect(result.current.isRunning).toBe(false);
  });

  it('requests a rebuild including attachments and enters the page phase', async () => {
    const { result } = await renderStarted();

    expect(apiv3Put).toHaveBeenCalledWith('/search/indices', {
      operation: 'rebuild',
      includeAttachments: true,
    });
    expect(toastSuccess).toHaveBeenCalledWith(REQUESTED);
    expect(result.current.state).toEqual({ phase: 'pagePhase' });
    expect(result.current.isRunning).toBe(true);
  });

  it('is running while the request is in flight and does not send a second request', async () => {
    let resolve!: (value: ApiResponse) => void;
    vi.mocked(apiv3Put).mockReturnValue(
      new Promise<ApiResponse>((r) => {
        resolve = r;
      }),
    );
    const { result } = renderHook(() => useAttachmentRebuild());

    let pending: Promise<void> | undefined;
    act(() => {
      pending = result.current.start(REQUESTED);
    });

    expect(result.current.state).toEqual({ phase: 'requested' });
    expect(result.current.isRunning).toBe(true);

    await act(async () => {
      await result.current.start(REQUESTED);
    });
    expect(apiv3Put).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolve(mock<ApiResponse>());
      await pending;
    });
    expect(result.current.state).toEqual({ phase: 'pagePhase' });
  });

  it('shows the attachment phase progress and completes on FinishAddAttachment', async () => {
    const { result } = await renderStarted();

    socketHarness.emit(SocketEventName.FinishAddPage, {
      totalCount: 5,
      count: 5,
    });
    expect(result.current.state.phase).toBe('attachmentPhase');
    expect(result.current.isRunning).toBe(true);

    socketHarness.emit(SocketEventName.AddAttachmentProgress, {
      totalCount: 10,
      count: 3,
    });
    expect(result.current.state).toEqual({
      phase: 'attachmentPhase',
      count: 3,
      totalCount: 10,
    });
    expect(result.current.isRunning).toBe(true);

    socketHarness.emit(SocketEventName.FinishAddAttachment, {
      totalCount: 10,
      count: 10,
    });
    expect(result.current.state).toEqual({
      phase: 'completed',
      count: 10,
      totalCount: 10,
    });
    expect(result.current.isRunning).toBe(false);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('reports an attachment phase failure exactly once, with its reason, and can be started again', async () => {
    const { result } = await renderStarted();
    socketHarness.emit(SocketEventName.FinishAddPage, {
      totalCount: 5,
      count: 5,
    });

    socketHarness.emit(SocketEventName.AttachmentRebuildingFailed, {
      error: 'boom',
    });
    socketHarness.emit(SocketEventName.AttachmentRebuildingFailed, {
      error: 'boom',
    });

    expect(result.current.state).toEqual({ phase: 'failed', notify: true });
    expect(result.current.isRunning).toBe(false);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith(
      'admin:attachment_full_text_search.rebuild.failed_with_reason {"reason":"boom"}',
    );

    await act(async () => {
      await result.current.start(REQUESTED);
    });
    expect(result.current.state).toEqual({ phase: 'pagePhase' });
  });

  it('does not report a page phase failure, nor the attachment failure that follows it', async () => {
    const { result } = await renderStarted();

    socketHarness.emit(SocketEventName.RebuildingFailed, { error: 'es down' });
    socketHarness.emit(SocketEventName.AttachmentRebuildingFailed, {
      error: 'es down',
    });

    expect(result.current.state).toEqual({ phase: 'failed', notify: false });
    expect(result.current.isRunning).toBe(false);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('warns that a rebuild is in progress on 409 and becomes startable once that rebuild ends', async () => {
    vi.mocked(apiv3Put).mockRejectedValue([
      { code: 'rebuild_in_progress', message: 'already running' },
    ]);
    const { result } = await renderStarted();

    expect(toastWarning).toHaveBeenCalledWith(
      'admin:attachment_full_text_search.rebuild.in_progress',
    );
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(result.current.state).toEqual({ phase: 'busyElsewhere' });
    expect(result.current.isRunning).toBe(true);

    socketHarness.emit(SocketEventName.FinishAddAttachment, {
      totalCount: 1,
      count: 1,
    });
    expect(result.current.state).toEqual({ phase: 'idle' });
    expect(result.current.isRunning).toBe(false);
  });

  it('reports other request failures as errors and returns to idle', async () => {
    vi.mocked(apiv3Put).mockRejectedValue([
      { code: 'feature_disabled', message: 'disabled' },
    ]);
    const { result } = await renderStarted();

    expect(toastError).toHaveBeenCalledWith(
      'admin:attachment_full_text_search.rebuild.request_failed',
    );
    expect(toastWarning).not.toHaveBeenCalled();
    expect(result.current.state).toEqual({ phase: 'idle' });
    expect(result.current.isRunning).toBe(false);
  });

  it('follows the attachment phase of a rebuild started elsewhere', () => {
    const { result } = renderHook(() => useAttachmentRebuild());

    socketHarness.emit(SocketEventName.AddAttachmentProgress, {
      totalCount: 4,
      count: 1,
    });

    expect(result.current.state).toEqual({
      phase: 'attachmentPhase',
      count: 1,
      totalCount: 4,
    });
    expect(result.current.isRunning).toBe(true);
  });

  it('stops listening to the socket when unmounted', () => {
    const { unmount } = renderHook(() => useAttachmentRebuild());
    expect(socketHarness.listenerCount()).toBe(5);

    unmount();

    expect(socketHarness.listenerCount()).toBe(0);
  });
});
