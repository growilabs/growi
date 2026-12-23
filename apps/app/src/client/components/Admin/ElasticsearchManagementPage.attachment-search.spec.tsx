// @vitest-environment happy-dom

import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Socket } from 'socket.io-client';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import { apiv3Get, apiv3Put } from '~/client/util/apiv3-client';
import { toastError } from '~/client/util/toastr';
import type { AttachmentSearchConfig } from '~/features/search-attachments/interfaces/attachment-search';
import { SocketEventName } from '~/interfaces/websocket';

import { ElasticsearchManagementPage } from './ElasticsearchManagementPage';

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: vi.fn(),
  apiv3Put: vi.fn(),
  apiv3Post: vi.fn(),
}));
vi.mock('~/client/util/toastr', () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
}));
const useAdminSocket = vi.hoisted(() => vi.fn());
vi.mock('~/features/admin/states/socket-io', () => ({ useAdminSocket }));
// Render i18n keys verbatim so assertions target which message is shown, not its copy.
vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));
vi.mock('./AuditLogIndexManagement', () => ({
  AuditLogIndexManagement: () => null,
}));

const K = 'attachment_full_text_search';
const CONFIG_PATH = '/admin/attachment-search/config';
const FAILURES_PATH = '/admin/attachment-search/failures';
const INDICES_PATH = '/search/indices';

type ApiResponse = Awaited<ReturnType<typeof apiv3Get>>;
type Listener = (payload: unknown) => void;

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

const ENABLED_CONFIG = configOf({
  extractorUri: 'http://extractor:3004',
  hasExtractorToken: true,
  isAttachmentFullTextSearchEnabled: true,
});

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

  return { socket, emit };
};

const renderPage = () =>
  render(
    <SWRConfig
      value={{
        provider: () => new Map(),
        dedupingInterval: 0,
        shouldRetryOnError: false,
      }}
    >
      <ElasticsearchManagementPage />
    </SWRConfig>,
  );

const rebuildButton = () =>
  screen.getByRole('button', {
    name: 'page_data_index_management.rebuild_button',
  });
const includeAttachmentsCheckbox = () =>
  screen.queryByRole('checkbox', { name: `${K}.rebuild.include_attachments` });
const failuresHeading = () =>
  screen.queryByRole('heading', { name: `${K}.failures.title` });

describe('ElasticsearchManagementPage with attachment full-text search', () => {
  let socketHarness: ReturnType<typeof createSocket>;
  let currentConfig: AttachmentSearchConfig;

  beforeEach(() => {
    vi.mocked(apiv3Get).mockReset();
    vi.mocked(apiv3Put).mockReset();
    vi.mocked(toastError).mockReset();
    socketHarness = createSocket();
    useAdminSocket.mockReturnValue(socketHarness.socket);
    currentConfig = ENABLED_CONFIG;

    const dataOf = (path: string): unknown => {
      switch (path) {
        case INDICES_PATH:
          return { info: { isNormalized: true, indices: null, aliases: null } };
        case CONFIG_PATH:
          return { config: currentConfig };
        case FAILURES_PATH:
          return { items: [], total: 0 };
        default:
          throw new Error(`unexpected GET ${path}`);
      }
    };
    vi.mocked(apiv3Get).mockImplementation((path: string) =>
      Promise.resolve(responseOf(dataOf(path))),
    );
    vi.mocked(apiv3Put).mockResolvedValue(responseOf({}));
  });

  const enableFeatureOnConfigSave = () => {
    vi.mocked(apiv3Put).mockImplementation((path: string) => {
      if (path === CONFIG_PATH) {
        currentConfig = ENABLED_CONFIG;
      }
      return Promise.resolve(responseOf({}));
    });
  };

  const renderReady = async () => {
    const view = renderPage();
    await waitFor(() => expect(rebuildButton()).toBeEnabled());
    return view;
  };

  // The attachment section grows after mount, so it must not sit above the
  // audit log section that #audit-log-index-management deep links scroll to.
  it('puts the attachment section last, after the audit log section', async () => {
    await renderReady();

    const headings = screen
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent);
    expect(headings).toEqual([
      'page_data_index_management.page_data_management',
      'audit_log_index_management.audit_log_index_management',
      `${K}.title`,
    ]);
    expect(
      await screen.findByLabelText(`${K}.extractor_uri`),
    ).toBeInTheDocument();
  });

  it('shows neither the option nor the failures section while the feature is disabled, and rebuilds pages only', async () => {
    currentConfig = configOf();
    const user = userEvent.setup();
    await renderReady();
    await screen.findByLabelText(`${K}.extractor_uri`);

    expect(includeAttachmentsCheckbox()).not.toBeInTheDocument();
    expect(failuresHeading()).not.toBeInTheDocument();

    await user.click(rebuildButton());

    await waitFor(() => expect(apiv3Put).toHaveBeenCalledTimes(1));
    expect(apiv3Put).toHaveBeenCalledWith(INDICES_PATH, {
      operation: 'rebuild',
    });
  });

  it('shows the option and the failures section right after the first save enables the feature', async () => {
    currentConfig = configOf();
    const user = userEvent.setup();
    enableFeatureOnConfigSave();
    await renderReady();
    await user.type(
      await screen.findByLabelText(`${K}.extractor_uri`),
      'http://extractor:3004',
    );
    await user.type(screen.getByLabelText(`${K}.extractor_token`), 'token');
    expect(includeAttachmentsCheckbox()).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: `${K}.save` }));

    await waitFor(() => expect(includeAttachmentsCheckbox()).toBeChecked());
    expect(await screen.findByText(`${K}.failures.title`)).toBeInTheDocument();
  });

  it('links the reindex guidance to the rebuild controls', async () => {
    currentConfig = configOf();
    const user = userEvent.setup();
    enableFeatureOnConfigSave();
    await renderReady();
    await user.type(
      await screen.findByLabelText(`${K}.extractor_uri`),
      'http://extractor:3004',
    );
    await user.click(screen.getByRole('button', { name: `${K}.save` }));

    const link = await screen.findByRole('link', {
      name: `${K}.reindex_guidance_action`,
    });
    const targetId = link.getAttribute('href')?.slice(1) ?? '';
    expect(document.getElementById(targetId)).toContainElement(rebuildButton());
  });

  it('includes attachments by default and calls the existing rebuild once unchecked', async () => {
    const user = userEvent.setup();
    await renderReady();
    await waitFor(() => expect(includeAttachmentsCheckbox()).toBeChecked());

    await user.click(rebuildButton());
    await waitFor(() =>
      expect(apiv3Put).toHaveBeenCalledWith(INDICES_PATH, {
        operation: 'rebuild',
        includeAttachments: true,
      }),
    );

    // Finish that rebuild so the button can be pressed again
    socketHarness.emit(SocketEventName.FinishAddPage, {
      totalCount: 1,
      count: 1,
    });
    socketHarness.emit(SocketEventName.FinishAddAttachment, {
      totalCount: 1,
      count: 1,
    });
    await waitFor(() => expect(rebuildButton()).toBeEnabled());
    vi.mocked(apiv3Put).mockClear();

    const checkbox = includeAttachmentsCheckbox();
    if (checkbox == null) throw new Error('checkbox not rendered');
    await user.click(checkbox);
    await user.click(rebuildButton());

    await waitFor(() => expect(apiv3Put).toHaveBeenCalledTimes(1));
    expect(apiv3Put).toHaveBeenCalledWith(INDICES_PATH, {
      operation: 'rebuild',
    });
  });

  it('keeps the button disabled after FinishAddPage and enables it on FinishAddAttachment', async () => {
    const user = userEvent.setup();
    await renderReady();
    await waitFor(() => expect(includeAttachmentsCheckbox()).toBeChecked());
    await user.click(rebuildButton());
    await waitFor(() => expect(rebuildButton()).toBeDisabled());

    socketHarness.emit(SocketEventName.AddPageProgress, {
      totalCount: 2,
      count: 1,
    });
    socketHarness.emit(SocketEventName.FinishAddPage, {
      totalCount: 2,
      count: 2,
    });
    // The page phase has settled: the existing hook shows its completion
    expect(
      await screen.findByText(
        'page_data_index_management.rebuild_progress_completed',
      ),
    ).toBeInTheDocument();
    expect(rebuildButton()).toBeDisabled();

    socketHarness.emit(SocketEventName.FinishAddAttachment, {
      totalCount: 3,
      count: 3,
    });

    await waitFor(() => expect(rebuildButton()).toBeEnabled());
  });

  it('shows the page phase as in progress again on a second rebuild with attachments', async () => {
    const user = userEvent.setup();
    await renderReady();
    await waitFor(() => expect(includeAttachmentsCheckbox()).toBeChecked());
    await user.click(rebuildButton());
    socketHarness.emit(SocketEventName.AddPageProgress, {
      totalCount: 2,
      count: 1,
    });
    socketHarness.emit(SocketEventName.FinishAddPage, {
      totalCount: 2,
      count: 2,
    });
    await screen.findByText(
      'page_data_index_management.rebuild_progress_completed',
    );
    socketHarness.emit(SocketEventName.FinishAddAttachment, {
      totalCount: 1,
      count: 1,
    });
    await waitFor(() => expect(rebuildButton()).toBeEnabled());

    await user.click(rebuildButton());
    await waitFor(() => expect(apiv3Put).toHaveBeenCalledTimes(2));
    socketHarness.emit(SocketEventName.AddPageProgress, {
      totalCount: 2,
      count: 1,
    });

    expect(
      await screen.findByText(
        'page_data_index_management.rebuild_progress_processing',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        'page_data_index_management.rebuild_progress_completed',
      ),
    ).not.toBeInTheDocument();
  });

  it('shows the rebuild as in progress on 409 rebuild_in_progress', async () => {
    const user = userEvent.setup();
    vi.mocked(apiv3Put).mockRejectedValue([{ code: 'rebuild_in_progress' }]);
    await renderReady();
    await waitFor(() => expect(includeAttachmentsCheckbox()).toBeChecked());

    await user.click(rebuildButton());

    expect(
      await screen.findByText(`${K}.rebuild.in_progress`),
    ).toBeInTheDocument();
    expect(rebuildButton()).toBeDisabled();
  });

  it('toasts a page phase failure exactly once', async () => {
    const user = userEvent.setup();
    await renderReady();
    await waitFor(() => expect(includeAttachmentsCheckbox()).toBeChecked());
    await user.click(rebuildButton());
    await waitFor(() => expect(apiv3Put).toHaveBeenCalledTimes(1));

    socketHarness.emit(SocketEventName.RebuildingFailed, {
      error: 'page phase failed',
    });
    socketHarness.emit(SocketEventName.AttachmentRebuildingFailed, {
      error: 'skipped after page failure',
    });

    expect(await screen.findByText(`${K}.rebuild.failed`)).toBeInTheDocument();
    await waitFor(() => expect(rebuildButton()).toBeEnabled());
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it('shows progress and disables the button for a rebuild started elsewhere', async () => {
    await renderReady();
    await waitFor(() => expect(includeAttachmentsCheckbox()).toBeChecked());

    socketHarness.emit(SocketEventName.AddAttachmentProgress, {
      totalCount: 10,
      count: 3,
    });

    expect(
      await screen.findByText(
        `${K}.rebuild.progress ${JSON.stringify({ processed: 3, total: 10 })}`,
      ),
    ).toBeInTheDocument();
    expect(rebuildButton()).toBeDisabled();
    expect(apiv3Put).not.toHaveBeenCalled();
  });
});
