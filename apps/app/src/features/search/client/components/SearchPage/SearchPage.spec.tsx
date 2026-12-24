import React from 'react';
import type { IPageHasId } from '@growi/core';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { atom, createStore, Provider } from 'jotai';
import type { SWRInfiniteResponse } from 'swr/infinite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { apiv3Get } from '~/client/util/apiv3-client';
import type { IAttachmentHit } from '~/features/search-attachments/interfaces/attachment-search';
import type {
  IFacetedSearchResult,
  IFormattedSearchResult,
  IPageWithSearchMeta,
} from '~/interfaces/search';
import type { ISearchConfigurations } from '~/stores/search';

import type { SearchItemMutation } from '../../util/apply-search-item-mutation';
import {
  stubVirtualListLayout,
  type VirtualListLayoutStub,
} from './test-utils/virtual-list-layout-stub';

// --- Capture the props SearchPage hands to SearchPageBase ---------------------
// SearchPageBase itself is exercised by its own spec; here it is a passthrough
// stub that records the props so SearchPage's wiring can be asserted.
type CapturedSearchPageBaseProps = {
  pages?: IPageWithSearchMeta[];
  resetKey?: unknown;
  renderRowAside?: (page: IPageWithSearchMeta) => React.ReactNode;
  renderPreviewBody?: (
    page: IPageWithSearchMeta,
    body: React.ReactNode,
  ) => React.ReactNode;
  searchPager?: unknown;
  infiniteScroll?: {
    swrInfiniteResponse?: SWRInfiniteResponse<unknown, Error>;
    hasLoadedAll?: unknown;
    hasError?: unknown;
    onRetry?: () => void;
  };
  onSelectedPagesByCheckboxesChanged?: (a: number, b: number) => void;
  onItemMutated?: (mutation: SearchItemMutation) => void;
  searchControl?: React.ReactNode;
  searchResultListHead?: React.ReactNode;
  renderResultList?: (props: {
    pages: IPageWithSearchMeta[];
    scrollElement: HTMLElement | null;
    selectedPageId: string | undefined;
    onPageSelected: (page: IPageWithSearchMeta) => void;
  }) => React.ReactNode;
};

const searchPageBaseSpy = vi.hoisted(() => ({
  lastProps: undefined as CapturedSearchPageBaseProps | undefined,
  scrollElement: null as HTMLElement | null,
  deselectAll: vi.fn(),
  resetAfterMutation: vi.fn(),
}));

vi.mock('./SearchPageBase', () => ({
  SearchPageBase: React.forwardRef(
    (props: CapturedSearchPageBaseProps, ref: React.Ref<unknown>) => {
      searchPageBaseSpy.lastProps = props;
      // Populate the imperative ref so SearchPage's post-delete reset can reach
      // resetAfterMutation() (the real SearchPageBase exposes it via
      // IResettableAfterMutation).
      if (ref != null && typeof ref === 'object') {
        (ref as React.MutableRefObject<unknown>).current = {
          selectAll: vi.fn(),
          deselectAll: searchPageBaseSpy.deselectAll,
          getSelectedPageIds: () => new Set<string>(),
          resetAfterMutation: searchPageBaseSpy.resetAfterMutation,
        };
      }
      // Render the searchControl slot so the bulk-delete button reached through
      // SearchControl.collapseContents is observable in the DOM (Req 5.2).
      // Every row gets its aside and the first page is previewed, as the real
      // list would do for visible rows and the selected page.
      // A replacement list gets the scroll element a test provides.
      const previewed = props.pages?.[0];
      return (
        <>
          {props.searchControl}
          {props.searchResultListHead}
          {props.renderResultList != null
            ? props.renderResultList({
                pages: props.pages ?? [],
                scrollElement: searchPageBaseSpy.scrollElement,
                selectedPageId: previewed?.data._id,
                onPageSelected: vi.fn(),
              })
            : props.pages?.map((page) => (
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

// --- Controlled search-store hooks -------------------------------------------
const searchStoreSpy = vi.hoisted(() => ({
  infiniteResponse: undefined as
    | SWRInfiniteResponse<IFormattedSearchResult, Error>
    | undefined,
  mutateSearchInfiniteChunks: vi.fn(),
}));

vi.mock('~/stores/search', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/stores/search')>()),
  useSWRINFxSearch: vi.fn(() => searchStoreSpy.infiniteResponse),
  mutateSearchInfiniteChunks: searchStoreSpy.mutateSearchInfiniteChunks,
  DEFAULT_SEARCH_CHUNK_SIZE: 20,
}));

// The attachment-hit request is the network boundary; useAttachmentHits runs
// for real on SWR's global cache, so each test uses its own keyword.
vi.mock('~/client/util/apiv3-client', () => ({ apiv3Get: vi.fn() }));

// The apiv1 search is the network boundary of both infinite searches. Routed
// by `facet` so a test can answer the page search and the attachments-only
// search separately.
type SearchRequestParams = {
  q: string;
  facet?: string;
  limit: number;
  offset: number;
};
const apiv1Spy = vi.hoisted(() => ({
  pageSearch: vi.fn<(params: SearchRequestParams) => Promise<unknown>>(),
  attachmentSearch: vi.fn<(params: SearchRequestParams) => Promise<unknown>>(),
}));
vi.mock('~/client/util/apiv1-client', () => ({
  apiGet: vi.fn((_path: string, params: SearchRequestParams) =>
    params.facet === 'attachments'
      ? apiv1Spy.attachmentSearch(params)
      : apiv1Spy.pageSearch(params),
  ),
}));
vi.mock('~/states/ui/device', () => ({
  useDeviceLargerThanLg: () => [true, vi.fn()],
}));

// --- Search keyword state -----------------------------------------------------
const keywordSpy = vi.hoisted(() => ({ keyword: 'initial-keyword' }));
vi.mock('~/states/search', () => ({
  useSearchKeyword: vi.fn(() => keywordSpy.keyword),
  useSetSearchKeyword: vi.fn(() => vi.fn()),
}));

// --- Server-configuration atoms (read via jotai useAtomValue) ----------------
// Matches the production default (server-configurations.ts: atom<number>(50))
// so chunk-size-dependent assertions (the ES max_result_window boundary below)
// exercise the same chunk size actually shipped, not an arbitrary stand-in (T-4).
const PROD_DEFAULT_CHUNK_SIZE = 50;
vi.mock('~/states/server-configurations', () => ({
  disableUserPagesAtom: atom(false),
  showPageLimitationLAtom: atom<number | undefined>(50),
  isAttachmentFullTextSearchEnabledAtom: atom(false),
}));

// --- Peripheral UI dependencies (never actually rendered here) ---------------
const searchControlSpy = vi.hoisted(() => ({
  isSortDisabled: undefined as boolean | undefined,
  onSearchInvoked: undefined as
    | ((
        keyword: string,
        configurations: Partial<ISearchConfigurations>,
      ) => void)
    | undefined,
}));
vi.mock('./SearchControl', () => ({
  // Render only the leading control and the collapse body (which contains the
  // bulk-delete button) so they are observable in the DOM, and keep the search
  // callback so a test can run the search again; the rest of SearchControl is
  // exercised by its own spec.
  // Like reactstrap's Collapse, a closed panel is hidden from assistive tech.
  default: (props: {
    leadingControl?: React.ReactNode;
    extraControls?: React.ReactNode;
    collapseContents?: React.ReactNode;
    isCollapsed?: boolean;
    isSortDisabled?: boolean;
    onSearchInvoked?: (
      keyword: string,
      configurations: Partial<ISearchConfigurations>,
    ) => void;
  }) => {
    searchControlSpy.onSearchInvoked = props.onSearchInvoked;
    searchControlSpy.isSortDisabled = props.isSortDisabled;
    return (
      <>
        {props.leadingControl}
        {props.extraControls}
        <div hidden={!props.isCollapsed}>{props.collapseContents}</div>
      </>
    );
  },
}));
vi.mock('./OperateAllControl', () => ({
  // Forward an imperative handle so SearchPage's selectAllControlRef is populated.
  // Without it, selectedPagesByCheckboxesChangedHandler bails out at its null-check
  // before updating selectedCount — the state that drives the delete button's
  // disabled attribute (Req 5.2).
  OperateAllControl: React.forwardRef(
    (_props: unknown, ref: React.Ref<unknown>) => {
      if (ref != null && typeof ref === 'object') {
        (ref as React.MutableRefObject<unknown>).current = {
          select: vi.fn(),
          deselect: vi.fn(),
          setIndeterminate: vi.fn(),
        };
      }
      return null;
    },
  ),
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
// Echo interpolation values after the key so displayed counts are observable.
vi.mock('next-i18next', () => ({
  useTranslation: vi.fn(() => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values == null
        ? key
        : `${key} ${Object.entries(values)
            .map(([name, value]) => `${name}=${value}`)
            .join(' ')}`,
  })),
}));

import {
  attachmentHitsModalAtom,
  attachmentPreviewFocusAtom,
} from '~/features/search-attachments/client';
import { isAttachmentFullTextSearchEnabledAtom } from '~/states/server-configurations';
import { useSWRINFxSearch } from '~/stores/search';

import { SearchPage } from './SearchPage';
import { usePageDeleteModalForBulkDeletion } from './SearchPageBase';

const mockedBulkDeletionHook = vi.mocked(usePageDeleteModalForBulkDeletion);

const createInfiniteResponse = (
  data: IFormattedSearchResult[] | undefined,
  error?: Error,
): SWRInfiniteResponse<IFormattedSearchResult, Error> =>
  mock<SWRInfiniteResponse<IFormattedSearchResult, Error>>({
    data,
    size: data?.length ?? 1,
    setSize: vi.fn(),
    mutate: vi.fn(),
    error,
  });

const createChunk = (ids: string[]): IFormattedSearchResult =>
  mock<IFormattedSearchResult>({
    data: ids.map((id) =>
      mock<IPageWithSearchMeta>({
        data: mock<IPageHasId>({ _id: id, path: `/page/${id}` }),
      }),
    ),
    meta: { total: 42, took: 3, hitsCount: ids.length },
  });

// Full chunks (hitsCount === the mocked chunk size) against a huge total, so
// merged.isReachingEnd stays false and only the result-window guard can stop
// the load.
const createFullChunks = (count: number): IFormattedSearchResult[] =>
  Array.from({ length: count }, () =>
    mock<IFormattedSearchResult>({
      data: [],
      meta: { total: 1_000_000, took: 1, hitsCount: PROD_DEFAULT_CHUNK_SIZE },
    }),
  );

describe('SearchPage infinite-scroll wiring', () => {
  beforeEach(() => {
    searchPageBaseSpy.lastProps = undefined;
    keywordSpy.keyword = 'initial-keyword';
    searchStoreSpy.infiniteResponse = createInfiniteResponse([
      createChunk(['a', 'b']),
    ]);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('does not hand a numbered pager element to SearchPageBase (searchPager is null)', () => {
    render(<SearchPage />);

    // The legacy PaginationWrapper element is gone; infinite scroll drives paging.
    expect(searchPageBaseSpy.lastProps?.searchPager).toBeFalsy();
  });

  it('passes an infiniteScroll prop carrying the SWRInfinite response and a boolean hasLoadedAll, plus a string resetKey', () => {
    // one FULL chunk (hitsCount === chunk size) against a large total => not at
    // the end, so hasLoadedAll is a meaningful false here.
    searchStoreSpy.infiniteResponse = createInfiniteResponse(
      createFullChunks(1),
    );

    render(<SearchPage />);

    const props = searchPageBaseSpy.lastProps;
    expect(props?.infiniteScroll).toBeDefined();
    expect(props?.infiniteScroll?.swrInfiniteResponse).toBe(
      searchStoreSpy.infiniteResponse,
    );
    expect(props?.infiniteScroll?.hasLoadedAll).toBe(false);
    expect(typeof props?.resetKey).toBe('string');
  });

  it('keeps resetKey stable when only the loaded size grows, but changes it when the keyword changes', () => {
    const { rerender } = render(<SearchPage />);
    const resetKeyInitial = searchPageBaseSpy.lastProps?.resetKey;
    expect(typeof resetKeyInitial).toBe('string');

    // Simulate an infinite-scroll append: more chunks loaded, same search identity.
    searchStoreSpy.infiniteResponse = createInfiniteResponse([
      createChunk(['a', 'b']),
      createChunk(['c', 'd']),
    ]);
    rerender(<SearchPage />);
    const resetKeyAfterAppend = searchPageBaseSpy.lastProps?.resetKey;
    expect(resetKeyAfterAppend).toBe(resetKeyInitial);

    // A new keyword is a new search identity => resetKey must change.
    keywordSpy.keyword = 'different-keyword';
    rerender(<SearchPage />);
    const resetKeyAfterKeywordChange = searchPageBaseSpy.lastProps?.resetKey;
    expect(resetKeyAfterKeywordChange).not.toBe(resetKeyInitial);
  });
});

// Req 1.6 — on additional-load failure, auto-loading halts (tight-loop
// prevention), already-loaded results are preserved, and retry revalidates.
describe('SearchPage additional-load failure handling (Req 1.6)', () => {
  beforeEach(() => {
    searchPageBaseSpy.lastProps = undefined;
    keywordSpy.keyword = 'initial-keyword';
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('reports the error without claiming every result is loaded, while preserving loaded pages', () => {
    // A non-terminal result (one of many chunks loaded) that also errored.
    // SearchPageBase stops the sentinel on hasError (see its spec).
    // The chunk reports a full hitsCount, so it does not signal the end.
    const fullChunk = mock<IFormattedSearchResult>({
      ...createChunk(['a', 'b']),
      meta: { total: 1000, took: 3, hitsCount: PROD_DEFAULT_CHUNK_SIZE },
    });
    searchStoreSpy.infiniteResponse = createInfiniteResponse(
      [fullChunk],
      new Error('load failed'),
    );

    render(<SearchPage />);

    const infiniteScroll = searchPageBaseSpy.lastProps?.infiniteScroll;
    expect(infiniteScroll?.hasError).toBe(true);
    // Not every result is loaded, so the list size stays unknown.
    expect(infiniteScroll?.hasLoadedAll).toBe(false);

    // Already-loaded results are still handed down (not discarded on error).
    expect(searchPageBaseSpy.lastProps?.pages).toHaveLength(2);
  });

  // A-4: an argument-less mutate() would re-fetch every loaded chunk;
  // re-requesting the current size re-fetches only the failed one (the
  // resulting request count is pinned against real SWR in
  // search.infinite-cache.spec.tsx).
  it('retries by re-requesting the current size, without revalidating every chunk (A-4)', () => {
    searchStoreSpy.infiniteResponse = {
      ...createInfiniteResponse(
        [createChunk(['a', 'b']), createChunk(['c', 'd'])],
        new Error('load failed'),
      ),
      size: 3,
    };

    render(<SearchPage />);

    const infiniteScroll = searchPageBaseSpy.lastProps?.infiniteScroll;
    infiniteScroll?.onRetry?.();

    expect(searchStoreSpy.infiniteResponse?.setSize).toHaveBeenCalledWith(3);
    expect(searchStoreSpy.infiniteResponse?.mutate).not.toHaveBeenCalled();
  });

  it('allows auto-load when there is no error and the end is not reached', () => {
    // No error, one FULL chunk against a large total → auto-load must remain
    // enabled (a partial chunk would signal the end).
    searchStoreSpy.infiniteResponse = createInfiniteResponse(
      createFullChunks(1),
    );

    render(<SearchPage />);

    const infiniteScroll = searchPageBaseSpy.lastProps?.infiniteScroll;
    expect(infiniteScroll?.hasError).toBe(false);
    expect(infiniteScroll?.hasLoadedAll).toBe(false);
  });

  it('stops at the Elasticsearch max_result_window even when the total is not reached (P2-4)', () => {
    // chunk size is 50 (the production default — T-4). With 200 loaded chunks
    // the next offset is 200 * 50 = 10000, and 10000 + 50 > 10000 exceeds the
    // window, even though only 10000 of 1,000,000 results are fetched.
    searchStoreSpy.infiniteResponse = createInfiniteResponse(
      createFullChunks(200),
    );

    render(<SearchPage />);

    const infiniteScroll = searchPageBaseSpy.lastProps?.infiniteScroll;
    expect(infiniteScroll?.hasError).toBe(false);
    // Nothing more will be loaded, so the loaded results are the whole list.
    expect(infiniteScroll?.hasLoadedAll).toBe(true);
  });

  it('keeps auto-load enabled just below the max_result_window (P2-4 boundary)', () => {
    // 199 chunks => next offset 199 * 50 = 9950, and 9950 + 50 = 10000 is NOT
    // greater than the window, so loading may continue.
    searchStoreSpy.infiniteResponse = createInfiniteResponse(
      createFullChunks(199),
    );

    render(<SearchPage />);

    const infiniteScroll = searchPageBaseSpy.lastProps?.infiniteScroll;
    expect(infiniteScroll?.hasLoadedAll).toBe(false);
  });
});

// Req 5.1/5.3/7.2 — bulk-delete orchestration: only selected loaded pages are
// handed to the modal, and completing a delete resets the accumulation to the
// first chunk while clearing the selection.
describe('SearchPage bulk-delete orchestration (Req 5.1/5.3/7.2)', () => {
  beforeEach(() => {
    searchPageBaseSpy.lastProps = undefined;
    keywordSpy.keyword = 'initial-keyword';
    searchStoreSpy.infiniteResponse = createInfiniteResponse([
      createChunk(['a', 'b']),
    ]);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  // The onDeleted callback that SearchPage wires into the bulk-deletion hook.
  const getOnDeleted = () =>
    mockedBulkDeletionHook.mock.calls.at(-1)?.[2] as
      | ((...args: unknown[]) => void)
      | undefined;

  it('hands the accumulated pages array to the bulk-deletion hook (Req 5.1)', () => {
    searchStoreSpy.infiniteResponse = createInfiniteResponse([
      createChunk(['a', 'b']),
      createChunk(['c', 'd']),
    ]);

    render(<SearchPage />);

    // The first arg is the merged/accumulated pages across appends (4 pages).
    expect(mockedBulkDeletionHook.mock.calls.at(-1)?.[0]).toHaveLength(4);
  });

  it('re-fetches from the first chunk on delete completion: setSize(1) then mutate (Req 5.3)', () => {
    render(<SearchPage />);

    const swr = searchStoreSpy.infiniteResponse;
    // Nothing resets the accumulation on a plain render.
    expect(swr?.setSize).not.toHaveBeenCalled();

    act(() => {
      getOnDeleted()?.();
    });

    expect(swr?.setSize).toHaveBeenCalledWith(1);
    expect(swr?.mutate).toHaveBeenCalledTimes(1);
  });

  // A-3/A-7: a bare `deselectAll()` + local `setSelectedCount(0)` only cleared
  // SearchPageBase's internal Set — it never told the parent (selectAllControlRef
  // header checkbox) to deselect, and never reset the right-pane preview, so a
  // deleted page could stay visually selected/previewed after the reload.
  // `resetAfterMutation()` bundles both.
  it('resets selection AND the right-pane preview via resetAfterMutation on delete completion (Req 7.2, A-3/A-7)', () => {
    render(<SearchPage />);

    expect(searchPageBaseSpy.resetAfterMutation).not.toHaveBeenCalled();

    act(() => {
      getOnDeleted()?.();
    });

    expect(searchPageBaseSpy.resetAfterMutation).toHaveBeenCalledTimes(1);
  });

  // A-1: mutateSearching()'s filtered mutate() never reaches an active
  // useSWRInfinite subscription, so SearchPage must apply a row change to its
  // OWN cache — in place, since revalidating would re-fetch every loaded chunk.
  it('applies a row change to its own cached chunks without revalidating (A-1)', () => {
    render(<SearchPage />);

    act(() => {
      searchPageBaseSpy.lastProps?.onItemMutated?.({
        type: 'deleted',
        path: '/page/a',
        isRecursively: false,
      });
    });

    const swr = searchStoreSpy.infiniteResponse;
    const [boundMutate, updater] =
      searchStoreSpy.mutateSearchInfiniteChunks.mock.calls.at(-1) ?? [];
    // Rewrites THIS response's cache...
    expect(boundMutate).toBe(swr?.mutate);
    // ...with the reported change applied...
    const updated = updater?.(createChunk(['a', 'b']));
    expect(
      updated?.data.map((page: IPageWithSearchMeta) => page.data._id),
    ).toEqual(['b']);
    // ...and never through a revalidating mutate().
    expect(swr?.mutate).not.toHaveBeenCalled();
  });
});

// Req 5.2 — the bulk-delete execution button must be disabled while the selection
// is empty and become enabled once at least one loaded page is selected.
describe('SearchPage bulk-delete disabling (Req 5.2)', () => {
  beforeEach(() => {
    searchPageBaseSpy.lastProps = undefined;
    keywordSpy.keyword = 'initial-keyword';
    searchStoreSpy.infiniteResponse = createInfiniteResponse([
      createChunk(['a', 'b']),
    ]);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const getDeleteButton = (container: HTMLElement) =>
    container.querySelector<HTMLButtonElement>(
      'button.open-delete-modal-button',
    );

  it('disables the bulk-delete button while nothing is selected (Req 5.2)', () => {
    const { container } = render(<SearchPage />);

    // selectedCount starts at 0 → the execute-delete button must be disabled.
    expect(getDeleteButton(container)).toBeDisabled();
  });

  it('enables the bulk-delete button once at least one page is selected (Req 5.2)', () => {
    const { container } = render(<SearchPage />);
    expect(getDeleteButton(container)).toBeDisabled();

    // Simulate an individual-checkbox selection reported up from SearchPageBase
    // (2 of 4 loaded rows selected) — selectedCount becomes non-zero.
    act(() => {
      searchPageBaseSpy.lastProps?.onSelectedPagesByCheckboxesChanged?.(2, 4);
    });

    expect(getDeleteButton(container)).toBeEnabled();
  });
});

describe('SearchPage selected-count display (Req 4.4/4.7)', () => {
  beforeEach(() => {
    searchPageBaseSpy.lastProps = undefined;
    keywordSpy.keyword = 'initial-keyword';
    searchStoreSpy.infiniteResponse = createInfiniteResponse([
      createChunk(['a', 'b']),
    ]);
    vi.clearAllMocks();
  });

  const COUNT_KEY = 'search_result.selected_count_of_loaded';
  const STATUS_KEY = 'search_result.selected_count';

  it('shows no selection out of the loaded results initially', () => {
    const { getByText } = render(<SearchPage />);

    expect(
      getByText(`${COUNT_KEY} selectedCount=0 loadedCount=2`),
    ).toBeInTheDocument();
  });

  it('announces only the selected count, so loading more results is not announced', () => {
    const { getByRole, rerender } = render(<SearchPage />);
    act(() => {
      searchPageBaseSpy.lastProps?.onSelectedPagesByCheckboxesChanged?.(1, 2);
    });
    expect(getByRole('status')).toHaveTextContent(
      `${STATUS_KEY} selectedCount=1`,
    );

    searchStoreSpy.infiniteResponse = createInfiniteResponse([
      createChunk(['a', 'b']),
      createChunk(['c', 'd']),
    ]);
    rerender(<SearchPage />);

    expect(getByRole('status')).toHaveTextContent(
      `${STATUS_KEY} selectedCount=1`,
    );
    expect(getByRole('status')).not.toHaveTextContent('loadedCount');
  });

  it('updates the selected count when the selection changes', () => {
    const { getByText } = render(<SearchPage />);

    act(() => {
      searchPageBaseSpy.lastProps?.onSelectedPagesByCheckboxesChanged?.(1, 2);
    });

    expect(
      getByText(`${COUNT_KEY} selectedCount=1 loadedCount=2`),
    ).toBeInTheDocument();
  });

  it('announces a selection change while the bulk-delete panel stays closed', () => {
    const { getByRole } = render(<SearchPage />);

    // Selecting every loaded result does not open the panel.
    act(() => {
      searchPageBaseSpy.lastProps?.onSelectedPagesByCheckboxesChanged?.(2, 2);
    });

    expect(getByRole('status')).toHaveTextContent(
      `${STATUS_KEY} selectedCount=2`,
    );
  });

  it('keeps the selected count and grows the loaded count on append', () => {
    const { getByText, rerender } = render(<SearchPage />);

    act(() => {
      searchPageBaseSpy.lastProps?.onSelectedPagesByCheckboxesChanged?.(2, 2);
    });

    searchStoreSpy.infiniteResponse = createInfiniteResponse([
      createChunk(['a', 'b']),
      createChunk(['c', 'd']),
    ]);
    rerender(<SearchPage />);

    expect(
      getByText(`${COUNT_KEY} selectedCount=2 loadedCount=4`),
    ).toBeInTheDocument();
  });
});

// Req 1.1 / 1.6 / 3.1 / 3.2 / 3.3 / 3.5 / 3.6 / 3.7 — the search target and the
// attachment hits added to the page search ("all" and "pages only").
describe('SearchPage search target (all / pages only)', () => {
  const TOGGLE_NAME = /^search_result\.attachment_search\.target\.button /;
  const LOADING_NAME = 'search_result.attachment_search.loading';
  const matchButtonName = (count: number) =>
    new RegExp(
      `^search_result\\.attachment_search\\.match_with_names countText=search_result\\.attachment_search\\.count_exact count=${count} `,
    );

  // useAttachmentHits shares SWR's global cache across tests, so every test
  // searches its own keyword.
  let keywordCount = 0;
  const useNewKeyword = (): string => {
    keywordCount += 1;
    keywordSpy.keyword = `attachment-target-${keywordCount}`;
    return keywordSpy.keyword;
  };

  type ApiResponse = Awaited<ReturnType<typeof apiv3Get>>;
  const hitsResponse = (pageId: string, attachmentCount: number) => {
    const hits: IAttachmentHit[] = Array.from(
      { length: attachmentCount },
      (_, i) => ({
        attachmentId: `${pageId}-file-${i}`,
        pageId,
        fileName: `${pageId}-file-${i}.pdf`,
        originalName: `${pageId}-file-${i}.pdf`,
        fileFormat: 'application/pdf',
        fileSize: 100,
        snippets: [{ text: 'match', highlighted: true }],
        pageNumber: 1,
        label: null,
      }),
    );
    const response = mock<ApiResponse>();
    response.data = { enrichments: { [pageId]: { attachmentHits: hits } } };
    return response;
  };
  const attachmentRequests = () =>
    vi
      .mocked(apiv3Get)
      .mock.calls.filter(([path]) => path === '/search/attachments');

  const renderSearchPage = ({ enabled }: { enabled: boolean }) => {
    const store = createStore();
    store.set(isAttachmentFullTextSearchEnabledAtom, enabled);
    return render(
      <Provider store={store}>
        <SearchPage />
      </Provider>,
    );
  };

  const pickTarget = async (target: 'all' | 'pages') => {
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: TOGGLE_NAME }));
    await user.click(
      screen.getByRole('menuitem', {
        name: `search_result.attachment_search.target.${target}`,
      }),
    );
  };

  // Lets SWR start any request the render scheduled.
  const settle = () => act(async () => {});

  beforeEach(() => {
    vi.clearAllMocks();
    searchPageBaseSpy.lastProps = undefined;
    useNewKeyword();
    searchStoreSpy.infiniteResponse = createInfiniteResponse([
      createChunk(['a', 'b']),
    ]);
    vi.mocked(apiv3Get).mockResolvedValue(hitsResponse('a', 1));
  });

  it('starts on "all" and asks for the hits of the listed pages with the search term the page search sends', async () => {
    renderSearchPage({ enabled: true });

    expect(screen.getByRole('button', { name: TOGGLE_NAME })).toHaveTextContent(
      'target=search_result.attachment_search.target.all',
    );
    await waitFor(() =>
      expect(attachmentRequests()).toContainEqual([
        '/search/attachments',
        {
          q: `${keywordSpy.keyword} -prefix:/trash -prefix:/user`,
          pageIds: 'a,b',
        },
      ]),
    );
    expect(
      await screen.findByRole('button', { name: matchButtonName(1) }),
    ).toBeInTheDocument();
    expect(screen.getByRole('tablist')).toBeInTheDocument();
  });

  it('shows no target dropdown and asks for no hits when the feature is disabled', async () => {
    renderSearchPage({ enabled: false });
    await settle();

    expect(
      screen.queryByRole('button', { name: TOGGLE_NAME }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.getByTestId('preview-body')).toBeInTheDocument();
    expect(attachmentRequests()).toHaveLength(0);

    // Re-running the search behaves as "pages only" too.
    act(() => {
      searchControlSpy.onSearchInvoked?.(keywordSpy.keyword, {});
    });
    await settle();
    expect(attachmentRequests()).toHaveLength(0);
  });

  it('asks for no hits and adds nothing to the rows or the preview on "pages only"', async () => {
    renderSearchPage({ enabled: true });
    await pickTarget('pages');
    vi.mocked(apiv3Get).mockClear();

    act(() => {
      searchControlSpy.onSearchInvoked?.(keywordSpy.keyword, {});
    });
    await settle();

    expect(attachmentRequests()).toHaveLength(0);
    expect(screen.getByTestId('row-a')).toBeEmptyDOMElement();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.getByTestId('preview-body')).toBeInTheDocument();
  });

  it('keeps the selection and does not refetch the page search when switching between "all" and "pages only"', async () => {
    renderSearchPage({ enabled: true });
    const resetKeyBefore = searchPageBaseSpy.lastProps?.resetKey;
    const searchArgsBefore = vi.mocked(useSWRINFxSearch).mock.calls.at(-1);

    await pickTarget('pages');
    expect(searchPageBaseSpy.lastProps?.resetKey).toBe(resetKeyBefore);
    await pickTarget('all');
    expect(searchPageBaseSpy.lastProps?.resetKey).toBe(resetKeyBefore);

    expect(vi.mocked(useSWRINFxSearch).mock.calls.at(-1)).toEqual(
      searchArgsBefore,
    );
    const swr = searchStoreSpy.infiniteResponse;
    expect(swr?.setSize).not.toHaveBeenCalled();
    expect(swr?.mutate).not.toHaveBeenCalled();
  });

  it('shows the list without waiting for the attachment hits on "all"', async () => {
    vi.mocked(apiv3Get).mockReturnValue(new Promise<ApiResponse>(() => {}));

    renderSearchPage({ enabled: true });
    await settle();

    expect(screen.getByTestId('row-b')).toBeInTheDocument();
    expect(
      screen.getAllByRole('button', { name: LOADING_NAME }).length,
    ).toBeGreaterThan(0);
    expect(screen.getByTestId('preview-body')).toBeInTheDocument();
  });

  it('asks for the hits again and shows the new result when the same search is run again', async () => {
    vi.mocked(apiv3Get)
      .mockResolvedValueOnce(hitsResponse('a', 1))
      .mockResolvedValue(hitsResponse('a', 2));
    renderSearchPage({ enabled: true });
    expect(
      await screen.findByRole('button', { name: matchButtonName(1) }),
    ).toBeInTheDocument();
    const requestsBefore = attachmentRequests().length;

    act(() => {
      searchControlSpy.onSearchInvoked?.(keywordSpy.keyword, {});
    });

    expect(
      await screen.findByRole('button', { name: matchButtonName(2) }),
    ).toBeInTheDocument();
    expect(attachmentRequests().length).toBeGreaterThan(requestsBefore);
  });
});

// Req 1.5 / 1.10 / 2.9 / 3.4 / 3.7 — the "attachments only" target, and the
// refetch rules that tie it to the page search.
describe('SearchPage search target (attachments only)', () => {
  const TOGGLE_NAME = /^search_result\.attachment_search\.target\.button /;
  const ATTACHMENTS_TAB_NAME = /^search_result\.attachment_search\.tab_title/;
  const rowName = (fileName: string) =>
    new RegExp(
      `^search_result\\.attachment_search\\.row_aria_label fileName=${fileName} `,
    );

  // Both searches run for real on SWR's global cache, so every test searches
  // its own keyword.
  let keywordCount = 0;
  const useNewKeyword = (): string => {
    keywordCount += 1;
    keywordSpy.keyword = `attachments-only-${keywordCount}`;
    return keywordSpy.keyword;
  };

  const attachmentHit = (pageId: string, name: string): IAttachmentHit => ({
    attachmentId: `${name}-id`,
    pageId,
    fileName: `${name}-stored`,
    originalName: name,
    fileFormat: 'application/pdf',
    fileSize: 100,
    snippets: [{ text: 'match', highlighted: true }],
    pageNumber: 1,
    label: null,
  });
  const attachmentPage = (
    pageId: string,
    fileNames: string[],
  ): IPageWithSearchMeta =>
    mock<IPageWithSearchMeta>({
      data: mock<IPageHasId>({ _id: pageId, path: `/page/${pageId}` }),
      meta: {
        attachmentHits: fileNames.map((name) => attachmentHit(pageId, name)),
      },
    });
  // Fewer hits than the chunk size, so this chunk is the last one.
  const attachmentChunk = (
    pages: IPageWithSearchMeta[],
    overrides: Partial<IFacetedSearchResult['meta']> = {},
  ): IFacetedSearchResult => ({
    data: pages,
    meta: {
      facet: 'attachments',
      total: null,
      hitsCount: pages.length,
      primaryResultIncomplete: false,
      ...overrides,
    },
  });
  const pageChunk = (ids: string[]): IFormattedSearchResult => ({
    data: ids.map((id) =>
      mock<IPageWithSearchMeta>({
        data: mock<IPageHasId>({ _id: id, path: `/page/${id}` }),
      }),
    ),
    meta: { total: ids.length, took: 1, hitsCount: ids.length },
  });

  type ApiResponse = Awaited<ReturnType<typeof apiv3Get>>;
  const noHitsResponse = () => {
    const response = mock<ApiResponse>();
    response.data = { enrichments: {} };
    return response;
  };

  const renderSearchPage = () => {
    const store = createStore();
    store.set(isAttachmentFullTextSearchEnabledAtom, true);
    const ui = () => (
      <Provider store={store}>
        <SearchPage />
      </Provider>
    );
    const { rerender } = render(ui());
    return { store, rerender: () => rerender(ui()) };
  };

  const pickTarget = async (target: 'all' | 'pages' | 'attachments') => {
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: TOGGLE_NAME }));
    await user.click(
      screen.getByRole('menuitem', {
        name: `search_result.attachment_search.target.${target}`,
      }),
    );
  };

  const runSearchAgain = (
    configurations: Partial<ISearchConfigurations> = {},
  ) =>
    act(() => {
      searchControlSpy.onSearchInvoked?.(keywordSpy.keyword, configurations);
    });

  const settle = () => act(async () => {});

  const pinnedMatch = (pageId: string) => ({
    attachmentId: 'old-id',
    pageId,
    best: attachmentHit(pageId, 'old.pdf'),
  });

  let layout: VirtualListLayoutStub;

  beforeEach(async () => {
    vi.clearAllMocks();
    searchPageBaseSpy.lastProps = undefined;
    useNewKeyword();
    const { useSWRINFxSearch: realUseSWRINFxSearch } =
      await vi.importActual<typeof import('~/stores/search')>(
        '~/stores/search',
      );
    vi.mocked(useSWRINFxSearch).mockImplementation(realUseSWRINFxSearch);
    apiv1Spy.pageSearch.mockResolvedValue(pageChunk(['a', 'b']));
    apiv1Spy.attachmentSearch.mockResolvedValue(
      attachmentChunk([attachmentPage('p1', ['first.pdf'])]),
    );
    vi.mocked(apiv3Get).mockResolvedValue(noHitsResponse());
    layout = stubVirtualListLayout({ viewportHeight: 1000, rowHeight: 50 });
    searchPageBaseSpy.scrollElement = layout.scrollElement;
  });

  afterEach(() => {
    vi.mocked(useSWRINFxSearch).mockReset();
    apiv1Spy.pageSearch.mockReset();
    apiv1Spy.attachmentSearch.mockReset();
    searchPageBaseSpy.scrollElement = null;
    layout.restore();
  });

  it('lists one row per attachment from the attachments-only search, with the search term the page search sends', async () => {
    const hits = mock<ApiResponse>();
    hits.data = {
      enrichments: {
        p1: { attachmentHits: [attachmentHit('p1', 'first.pdf')] },
      },
    };
    vi.mocked(apiv3Get).mockResolvedValue(hits);
    renderSearchPage();
    await pickTarget('attachments');

    expect(
      await screen.findByRole('button', { name: rowName('first.pdf') }),
    ).toBeInTheDocument();
    expect(apiv1Spy.attachmentSearch).toHaveBeenCalledWith({
      q: encodeURIComponent(
        `${keywordSpy.keyword} -prefix:/trash -prefix:/user`,
      ),
      facet: 'attachments',
      limit: PROD_DEFAULT_CHUNK_SIZE,
      offset: 0,
    });
    // The page list is replaced, so the page-search rows are gone.
    expect(screen.queryByTestId('row-a')).not.toBeInTheDocument();
    // The preview opens on the attachment matches.
    expect(
      await screen.findByRole('tab', {
        name: ATTACHMENTS_TAB_NAME,
        selected: true,
      }),
    ).toBeInTheDocument();
  });

  it('shows no hit count, disables the sort and offers no bulk operations', async () => {
    renderSearchPage();
    await pickTarget('attachments');
    await screen.findByRole('button', { name: rowName('first.pdf') });

    expect(
      screen.queryByText(/search_result\.hit_number_unit/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/search_result\.page_number_unit/),
    ).not.toBeInTheDocument();
    expect(searchControlSpy.isSortDisabled).toBe(true);
    expect(
      document.querySelector('button.open-delete-modal-button'),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('delete')).not.toBeInTheDocument();
  });

  it('keeps the sort and the bulk operations on "all"', async () => {
    renderSearchPage();
    await settle();

    expect(searchControlSpy.isSortDisabled).toBeFalsy();
    expect(
      document.querySelector('button.open-delete-modal-button'),
    ).toBeInTheDocument();
  });

  it('shows "0" only once the attachments-only search has reached its end with no result', async () => {
    // A full chunk whose pages were all dropped: more may follow.
    apiv1Spy.attachmentSearch
      .mockResolvedValueOnce(
        attachmentChunk([], { hitsCount: PROD_DEFAULT_CHUNK_SIZE }),
      )
      .mockResolvedValue(attachmentChunk([]));
    renderSearchPage();
    await pickTarget('attachments');
    await waitFor(() =>
      expect(apiv1Spy.attachmentSearch).toHaveBeenCalledTimes(1),
    );
    await settle();

    expect(
      screen.queryByText(/search_result\.page_number_unit/),
    ).not.toBeInTheDocument();
    expect(searchPageBaseSpy.lastProps?.infiniteScroll?.hasLoadedAll).toBe(
      false,
    );

    // What the list's sentinel does: load the next chunk, the last one.
    await act(async () => {
      await searchPageBaseSpy.lastProps?.infiniteScroll?.swrInfiniteResponse?.setSize(
        2,
      );
    });

    expect(
      await screen.findByText(/search_result\.page_number_unit/),
    ).toBeInTheDocument();
    expect(searchPageBaseSpy.lastProps?.infiniteScroll?.hasLoadedAll).toBe(
      true,
    );
  });

  it('reports a failed load of the attachments-only search through the existing retry', async () => {
    apiv1Spy.attachmentSearch
      .mockResolvedValueOnce(
        attachmentChunk([], { primaryResultIncomplete: true }),
      )
      .mockResolvedValue(attachmentChunk([attachmentPage('p1', ['ok.pdf'])]));
    renderSearchPage();
    await pickTarget('attachments');

    await waitFor(() =>
      expect(searchPageBaseSpy.lastProps?.infiniteScroll?.hasError).toBe(true),
    );

    act(() => {
      searchPageBaseSpy.lastProps?.infiniteScroll?.onRetry?.();
    });

    expect(
      await screen.findByRole('button', { name: rowName('ok.pdf') }),
    ).toBeInTheDocument();
  });

  it('clears the selection and empties the preview and modal atoms when switching to and from "attachments only"', async () => {
    const { store } = renderSearchPage();
    await settle();
    const resetKeyOnAll = searchPageBaseSpy.lastProps?.resetKey;
    const modalPage = attachmentPage('a', []);

    act(() => {
      store.set(attachmentPreviewFocusAtom, {
        pageId: 'a',
        tab: 'attachments',
        pinned: pinnedMatch('a'),
      });
      store.set(attachmentHitsModalAtom, { page: modalPage, pinned: null });
    });
    await pickTarget('attachments');

    const resetKeyOnAttachments = searchPageBaseSpy.lastProps?.resetKey;
    expect(resetKeyOnAttachments).not.toBe(resetKeyOnAll);
    expect(store.get(attachmentPreviewFocusAtom)).toBeNull();
    expect(store.get(attachmentHitsModalAtom)).toBeNull();

    act(() => {
      store.set(attachmentPreviewFocusAtom, {
        pageId: 'p1',
        tab: 'attachments',
        pinned: null,
      });
      store.set(attachmentHitsModalAtom, { page: modalPage, pinned: null });
    });
    await pickTarget('pages');

    expect(searchPageBaseSpy.lastProps?.resetKey).not.toBe(
      resetKeyOnAttachments,
    );
    expect(store.get(attachmentPreviewFocusAtom)).toBeNull();
    expect(store.get(attachmentHitsModalAtom)).toBeNull();
  });

  it('empties the preview and modal atoms when the keyword changes on "all"', async () => {
    const { store, rerender } = renderSearchPage();
    await settle();

    act(() => {
      store.set(attachmentPreviewFocusAtom, {
        pageId: 'a',
        tab: 'attachments',
        pinned: pinnedMatch('a'),
      });
      store.set(attachmentHitsModalAtom, {
        page: attachmentPage('a', []),
        pinned: null,
      });
    });
    useNewKeyword();
    rerender();
    await settle();

    expect(store.get(attachmentPreviewFocusAtom)).toBeNull();
    expect(store.get(attachmentHitsModalAtom)).toBeNull();
  });

  it('asks again and shows the new result when the same search is run again on "attachments only", dropping the pinned attachment', async () => {
    apiv1Spy.attachmentSearch
      .mockResolvedValueOnce(
        attachmentChunk([attachmentPage('p1', ['before.pdf'])]),
      )
      .mockResolvedValue(
        attachmentChunk([attachmentPage('p1', ['after.pdf'])]),
      );
    const { store } = renderSearchPage();
    await pickTarget('attachments');
    await screen.findByRole('button', { name: rowName('before.pdf') });
    act(() => {
      store.set(attachmentPreviewFocusAtom, {
        pageId: 'p1',
        tab: 'attachments',
        pinned: pinnedMatch('p1'),
      });
    });
    const searchRequestsBefore = apiv1Spy.attachmentSearch.mock.calls.length;
    const hitRequestsBefore = vi.mocked(apiv3Get).mock.calls.length;

    runSearchAgain();

    expect(
      await screen.findByRole('button', { name: rowName('after.pdf') }),
    ).toBeInTheDocument();
    expect(apiv1Spy.attachmentSearch.mock.calls.length).toBeGreaterThan(
      searchRequestsBefore,
    );
    await waitFor(() =>
      expect(vi.mocked(apiv3Get).mock.calls.length).toBeGreaterThan(
        hitRequestsBefore,
      ),
    );
    expect(store.get(attachmentPreviewFocusAtom)?.pinned ?? null).toBeNull();
  });

  it('sends the attachment term without the trash exclusion when the trash is included', async () => {
    renderSearchPage();
    await pickTarget('attachments');
    await screen.findByRole('button', { name: rowName('first.pdf') });

    runSearchAgain({ includeTrashPages: true });

    await waitFor(() =>
      expect(apiv1Spy.attachmentSearch).toHaveBeenCalledWith(
        expect.objectContaining({
          q: encodeURIComponent(`${keywordSpy.keyword} -prefix:/user`),
        }),
      ),
    );
  });

  it('asks for the hits on "all" with a term without the trash exclusion when the trash is included', async () => {
    renderSearchPage();
    await settle();

    runSearchAgain({ includeTrashPages: true });

    await waitFor(() =>
      expect(vi.mocked(apiv3Get)).toHaveBeenCalledWith('/search/attachments', {
        q: `${keywordSpy.keyword} -prefix:/user`,
        pageIds: 'a,b',
      }),
    );
  });

  it('shows the new attachments-only result after the same search is run again on "all"', async () => {
    apiv1Spy.attachmentSearch
      .mockResolvedValueOnce(
        attachmentChunk([attachmentPage('p1', ['before.pdf'])]),
      )
      .mockResolvedValue(
        attachmentChunk([attachmentPage('p1', ['after.pdf'])]),
      );
    renderSearchPage();
    await pickTarget('attachments');
    await screen.findByRole('button', { name: rowName('before.pdf') });

    await pickTarget('all');
    runSearchAgain();
    await settle();
    await pickTarget('attachments');

    // Within SWR's dedupe window too, the list from before the re-run is
    // never shown again.
    expect(
      screen.queryByRole('button', { name: rowName('before.pdf') }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: rowName('after.pdf') }),
    ).toBeInTheDocument();
  });

  it('shows the new attachments-only result after an earlier keyword is searched again on "all"', async () => {
    const firstKeyword = keywordSpy.keyword;
    const secondKeyword = `${firstKeyword}-next`;
    let firstKeywordFile = 'before.pdf';
    apiv1Spy.attachmentSearch.mockImplementation(async ({ q }) =>
      attachmentChunk([
        attachmentPage('p1', [
          q.startsWith(encodeURIComponent(secondKeyword))
            ? 'second.pdf'
            : firstKeywordFile,
        ]),
      ]),
    );
    const { rerender } = renderSearchPage();
    await pickTarget('attachments');
    await screen.findByRole('button', { name: rowName('before.pdf') });

    // The handler runs on the render that still holds the previous keyword;
    // the URL then carries the new one.
    act(() => {
      searchControlSpy.onSearchInvoked?.(secondKeyword, {});
    });
    keywordSpy.keyword = secondKeyword;
    rerender();
    await screen.findByRole('button', { name: rowName('second.pdf') });

    await pickTarget('all');
    firstKeywordFile = 'after.pdf';
    act(() => {
      searchControlSpy.onSearchInvoked?.(firstKeyword, {});
    });
    keywordSpy.keyword = firstKeyword;
    rerender();
    await settle();
    await pickTarget('attachments');

    expect(
      screen.queryByRole('button', { name: rowName('before.pdf') }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: rowName('after.pdf') }),
    ).toBeInTheDocument();
  });

  it('shows the new page-search result after the same search is run again on "attachments only"', async () => {
    apiv1Spy.pageSearch
      .mockResolvedValueOnce(pageChunk(['before']))
      .mockResolvedValue(pageChunk(['after']));
    renderSearchPage();
    expect(await screen.findByTestId('row-before')).toBeInTheDocument();

    await pickTarget('attachments');
    await screen.findByRole('button', { name: rowName('first.pdf') });
    runSearchAgain();
    await settle();
    await pickTarget('all');

    expect(screen.queryByTestId('row-before')).not.toBeInTheDocument();
    expect(await screen.findByTestId('row-after')).toBeInTheDocument();
  });
});
