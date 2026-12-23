// @vitest-environment happy-dom

import React from 'react';
import type { IAttachmentHasId, IPageHasId } from '@growi/core';
import { act, render, screen, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import type { Socket } from 'socket.io-client';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import { apiGet } from '~/client/util/apiv1-client';
import { apiv3Get, apiv3Post, apiv3Put } from '~/client/util/apiv3-client';
import type { AttachmentSearchConfig } from '~/features/search-attachments/interfaces/attachment-search';
import type {
  IFormattedSearchResult,
  IPageWithSearchMeta,
} from '~/interfaces/search';
import { isAttachmentFullTextSearchEnabledAtom } from '~/states/server-configurations';

import { ElasticsearchManagementPage } from '../../../client/components/Admin/ElasticsearchManagementPage';
import PageAttachment from '../../../client/components/PageAccessoriesModal/PageAttachment';
import { SearchPage } from '../../search/client/components/SearchPage/SearchPage';

// --- API boundaries shared by the three screens -------------------------------
vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: vi.fn(),
  apiv3Put: vi.fn(),
  apiv3Post: vi.fn(),
}));
vi.mock('~/client/util/apiv1-client', () => ({ apiGet: vi.fn() }));
vi.mock('~/client/util/toastr', () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
}));
// Render i18n keys verbatim so assertions target which UI is shown, not its copy.
vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));

// --- SearchPage collaborators --------------------------------------------------
// SearchPageBase is a passthrough that renders the row aside and the preview
// body SearchPage hands it; the real list is exercised by its own spec.
type SearchPageBaseStubProps = {
  pages?: IPageWithSearchMeta[];
  searchControl?: React.ReactNode;
  renderRowAside?: (page: IPageWithSearchMeta) => React.ReactNode;
  renderPreviewBody?: (
    page: IPageWithSearchMeta,
    body: React.ReactNode,
  ) => React.ReactNode;
};
vi.mock('../../search/client/components/SearchPage/SearchPageBase', () => ({
  SearchPageBase: React.forwardRef(
    (props: SearchPageBaseStubProps, _ref: React.Ref<unknown>) => {
      const previewed = props.pages?.[0];
      return (
        <>
          {props.searchControl}
          {props.pages?.map((page) => (
            <div key={page.data._id} data-testid={`row-${page.data._id}`}>
              {props.renderRowAside?.(page)}
            </div>
          ))}
          {previewed != null && (
            <div data-testid="preview">
              {props.renderPreviewBody?.(
                previewed,
                <div data-testid="preview-body" />,
              ) ?? <div data-testid="preview-body" />}
            </div>
          )}
        </>
      );
    },
  ),
  usePageDeleteModalForBulkDeletion: vi.fn(() => vi.fn()),
}));
vi.mock('../../search/client/components/SearchPage/SearchControl', () => ({
  default: (props: { leadingControl?: React.ReactNode }) => (
    <>{props.leadingControl}</>
  ),
}));
vi.mock('../../search/client/components/SearchPage/OperateAllControl', () => ({
  OperateAllControl: () => null,
}));
vi.mock('~/client/components/NotAvailableForGuest', () => ({
  NotAvailableForGuest: ({ children }: { children?: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock('~/client/components/NotAvailableForReadOnlyUser', () => ({
  NotAvailableForReadOnlyUser: ({
    children,
  }: {
    children?: React.ReactNode;
  }) => <>{children}</>,
}));
vi.mock('~/states/search', () => ({
  useSearchKeyword: () => 'disabled-feature-keyword',
  useSetSearchKeyword: () => vi.fn(),
}));
vi.mock('~/states/ui/device', () => ({
  useDeviceLargerThanLg: () => [true, vi.fn()],
}));

// --- PageAttachment collaborators ----------------------------------------------
vi.mock('~/states/context', () => ({
  useIsGuestUser: () => false,
  useIsReadOnlyUser: () => false,
}));
vi.mock('~/states/page', () => ({
  useCurrentPageId: () => 'page-1',
  useCurrentPageData: () => ({ revision: { body: 'body' } }),
}));
vi.mock('~/states/ui/modal/delete-attachment', () => ({
  useDeleteAttachmentModalActions: () => ({ open: vi.fn() }),
}));
vi.mock('~/stores/attachment', () => ({
  useSWRxAttachments: () => ({
    data: {
      attachments: [
        mock<IAttachmentHasId>({
          _id: 'a1',
          originalName: 'one.pdf',
          fileFormat: 'application/pdf',
          filePathProxied: '/attachment/x',
          downloadPathProxied: '/download/x',
          createdAt: new Date('2026-01-01T00:00:00Z'),
        }),
      ],
      totalAttachments: 1,
      limit: 10,
    },
    remove: vi.fn(),
  }),
}));

// --- ElasticsearchManagementPage collaborators -----------------------------------
vi.mock('~/features/admin/states/socket-io', () => ({
  useAdminSocket: () => mock<Socket>(),
}));
vi.mock('../../../client/components/Admin/AuditLogIndexManagement', () => ({
  AuditLogIndexManagement: () => null,
}));

type ApiResponse = Awaited<ReturnType<typeof apiv3Get>>;

const responseOf = (data: unknown): ApiResponse => {
  const response = mock<ApiResponse>();
  response.data = data;
  return response;
};

const K = 'attachment_full_text_search';
const ATTACHMENT_HITS_PATH = '/search/attachments';
const CONFIG_PATH = '/admin/attachment-search/config';
const FAILURES_PATH = '/admin/attachment-search/failures';
const INDICES_PATH = '/search/indices';

const apiv3GetPaths = () =>
  vi.mocked(apiv3Get).mock.calls.map(([path]) => path);

const freshSwr = (children: React.ReactNode) => (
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

describe('attachment full-text search is invisible while the feature is disabled', () => {
  beforeEach(() => {
    vi.mocked(apiv3Get).mockReset();
    vi.mocked(apiv3Put).mockReset();
    vi.mocked(apiv3Post).mockReset();
    vi.mocked(apiGet).mockReset();
  });

  describe('search result page', () => {
    // With the feature on, every one of these requests would be answered with
    // a real attachment hit, so a leaked request would also leak the UI.
    const hit = {
      attachmentId: 'a-file',
      pageId: 'a',
      fileName: 'a-file.pdf',
      originalName: 'a-file.pdf',
      fileFormat: 'application/pdf',
      fileSize: 100,
      snippets: [{ text: 'match', highlighted: true }],
      pageNumber: 1,
      label: null,
    };

    beforeEach(() => {
      vi.mocked(apiv3Get).mockResolvedValue(
        responseOf({ enrichments: { a: { attachmentHits: [hit] } } }),
      );
      vi.mocked(apiGet).mockResolvedValue(
        mock<IFormattedSearchResult>({
          data: ['a', 'b'].map((id) =>
            mock<IPageWithSearchMeta>({
              data: mock<IPageHasId>({ _id: id, path: `/page/${id}` }),
            }),
          ),
          meta: { total: 2, took: 1, hitsCount: 2 },
        }),
      );
    });

    it('shows no target dropdown, no match button and no attachment tab, and requests no attachment hits', async () => {
      const store = createStore();
      store.set(isAttachmentFullTextSearchEnabledAtom, false);
      render(
        freshSwr(
          <Provider store={store}>
            <SearchPage />
          </Provider>,
        ),
      );
      // The page rows arrive from the page search, then any attachment request
      // the rows would trigger has had its chance to start.
      await screen.findByTestId('row-a');
      await act(async () => {});

      expect(
        screen.queryByRole('button', {
          name: /^search_result\.attachment_search\.target\.button /,
        }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', {
          name: /^search_result\.attachment_search\.match_with_names /,
        }),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
      expect(
        screen.queryByRole('tab', {
          name: /^search_result\.attachment_search\.tab_title/,
        }),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId('preview-body')).toBeInTheDocument();

      expect(apiv3GetPaths()).not.toContain(ATTACHMENT_HITS_PATH);
      const searchRequests = vi.mocked(apiGet).mock.calls;
      expect(searchRequests.length).toBeGreaterThan(0);
      for (const [, params] of searchRequests) {
        expect(params).not.toMatchObject({ facet: 'attachments' });
      }
    });
  });

  describe('attachment list of the page accessories modal', () => {
    it('shows no re-extract button on any row', () => {
      const store = createStore();
      store.set(isAttachmentFullTextSearchEnabledAtom, false);
      render(
        <Provider store={store}>
          <PageAttachment />
        </Provider>,
      );

      expect(screen.getByText('one.pdf')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /reextract/i }),
      ).not.toBeInTheDocument();
    });
  });

  describe('admin search page', () => {
    it('shows neither the include-attachments option nor the failures section, and never asks for failures', async () => {
      const config: AttachmentSearchConfig = {
        extractorUri: null,
        hasExtractorToken: false,
        timeoutMs: 90000,
        maxFileSizeBytes: 52428800,
        isAttachmentFullTextSearchEnabled: false,
        requiresReindex: false,
        useOnlyEnvVars: false,
      };
      vi.mocked(apiv3Get).mockImplementation((path: string) => {
        switch (path) {
          case INDICES_PATH:
            return Promise.resolve(
              responseOf({
                info: { isNormalized: true, indices: null, aliases: null },
              }),
            );
          case CONFIG_PATH:
            return Promise.resolve(responseOf({ config }));
          default:
            return Promise.reject(new Error(`unexpected GET ${path}`));
        }
      });

      render(freshSwr(<ElasticsearchManagementPage />));
      // The settings section is always shown; its form loads from the config.
      await screen.findByLabelText(`${K}.extractor_uri`);
      await waitFor(() =>
        expect(
          screen.getByRole('button', {
            name: 'page_data_index_management.rebuild_button',
          }),
        ).toBeEnabled(),
      );

      expect(
        screen.queryByRole('checkbox', {
          name: `${K}.rebuild.include_attachments`,
        }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: `${K}.failures.title` }),
      ).not.toBeInTheDocument();
      expect(apiv3GetPaths()).not.toContain(FAILURES_PATH);
    });
  });
});
