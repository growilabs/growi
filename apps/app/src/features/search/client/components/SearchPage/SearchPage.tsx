import React, {
  type ComponentProps,
  type JSX,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { useTranslation } from 'next-i18next';
import { useSWRConfig } from 'swr';
import { unstable_serialize } from 'swr/infinite';

import { NotAvailableForGuest } from '~/client/components/NotAvailableForGuest';
import { NotAvailableForReadOnlyUser } from '~/client/components/NotAvailableForReadOnlyUser';
import type {
  ISelectableAll,
  ISelectableAndIndeterminatable,
} from '~/client/interfaces/selectable-all';
import {
  type AttachmentHitsContext,
  AttachmentHitsModal,
  AttachmentMatchButton,
  AttachmentPreviewTabs,
  AttachmentResultList,
  attachmentHitsModalAtom,
  attachmentPreviewFocusAtom,
  getAttachmentSearchInfiniteKey,
  groupPageIdsForAttachmentHits,
  mergeInfiniteAttachmentSearchResult,
  refreshAttachmentHits,
  type SearchTarget,
  SearchTargetDropdown,
  useSWRINFxAttachmentSearch,
} from '~/features/search-attachments/client';
import { FACET_SEARCH_MAX_LIMIT } from '~/features/search-attachments/interfaces/attachment-search';
import {
  type IPageWithSearchMeta,
  SORT_AXIS,
  SORT_ORDER,
} from '~/interfaces/search';
import { useSearchKeyword, useSetSearchKeyword } from '~/states/search';
import {
  disableUserPagesAtom,
  isAttachmentFullTextSearchEnabledAtom,
  showPageLimitationLAtom,
} from '~/states/server-configurations';
import {
  createSearchQuery,
  DEFAULT_SEARCH_CHUNK_SIZE,
  getSearchInfiniteKey,
  type ISearchConditions,
  type ISearchConfigurations,
  mutateSearchInfiniteChunks,
  toSearchInfiniteConfigurations,
  useSWRINFxSearch,
} from '~/stores/search';

import {
  applySearchItemMutation,
  type SearchItemMutation,
} from '../../util/apply-search-item-mutation';
import { mergeInfiniteSearchResult } from '../../util/infinite-search-result';
import {
  buildSearchQuery,
  createEmptyFilterState,
  normalizeKeyword,
  parseSearchQuery,
} from '../../utils/search-query';
import { OperateAllControl } from './OperateAllControl';
import SearchControl from './SearchControl';
import type {
  IResettableAfterMutation,
  IReturnSelectedPageIds,
} from './SearchPageBase';
import {
  SearchPageBase,
  usePageDeleteModalForBulkDeletion,
} from './SearchPageBase';

import styles from './SearchPage.module.scss';

// Elasticsearch `index.max_result_window` default. A query is rejected once
// `limit + offset` exceeds it, so infinite scroll must stop before that point.
const ES_MAX_RESULT_WINDOW = 10000;

// What `unstable_serialize` returns for a getKey that yields null: no search is
// cached under it, and clearing it would hit the bare `$inf$` entry.
const NULL_INFINITE_KEY = unstable_serialize(() => null);

// Heads of the two infinite searches' SWR keys, used to drop the cached chunks
// of the search that is not selected.
const PAGE_SEARCH_KEY_HEAD = '/search/infinite';
const ATTACHMENT_SEARCH_KEY_HEAD = '/search/attachments/infinite';

// The search runs off the raw `?q=` (which already carries the operators), so the
// structured filters are always empty here. Shared to keep the SWR key stable.
const EMPTY_FILTER_STATE = createEmptyFilterState();

/**
 * What both infinite searches' hooks are given for a `?q=` keyword and the
 * configurations of the search control. The search handler derives them for
 * the keyword it is about to set, before the render that will use it.
 */
const toSearchInputs = (
  keyword: string | null,
  configurations: Partial<ISearchConfigurations>,
  chunkSize: number,
) => {
  const pageSearchKeyword = keyword ?? '';
  // The same search term the page search sends (design.md, SearchPage).
  const attachmentQuery = createSearchQuery(
    pageSearchKeyword,
    EMPTY_FILTER_STATE,
    configurations.includeTrashPages ?? false,
    configurations.includeUserPages ?? false,
  );
  return {
    pageSearchKeyword,
    pageSearchConfigurations: {
      ...configurations,
      filters: EMPTY_FILTER_STATE,
      limit: chunkSize,
    },
    attachmentQuery,
    // The term always carries the `-prefix:` exclusions, so an empty keyword
    // is checked on its own, as the page search does.
    attachmentSearchQuery:
      pageSearchKeyword.length > 0 ? attachmentQuery : null,
    attachmentChunkSize: Math.min(chunkSize, FACET_SEARCH_MAX_LIMIT),
  };
};

type SearchInputs = ReturnType<typeof toSearchInputs>;

// The combined `$inf$` key one of the searches' hooks uses for these inputs.
const serializeInfiniteKey = (
  isAttachmentSearch: boolean,
  inputs: SearchInputs,
): string =>
  isAttachmentSearch
    ? unstable_serialize((pageIndex, previous) =>
        getAttachmentSearchInfiniteKey(
          pageIndex,
          previous,
          inputs.attachmentSearchQuery,
          inputs.attachmentChunkSize,
        ),
      )
    : unstable_serialize((pageIndex, previous) =>
        getSearchInfiniteKey(
          pageIndex,
          previous,
          inputs.pageSearchKeyword,
          toSearchInfiniteConfigurations(null, inputs.pageSearchConfigurations),
        ),
      );

/**
 * SearchResultListHead
 */

type SearchResultListHeadProps = {
  total: number;
  took?: number;
};

const SearchResultListHead = React.memo(
  (props: SearchResultListHeadProps): JSX.Element => {
    const { t } = useTranslation();

    const { total, took } = props;

    if (total === 0) {
      return (
        <div className="d-flex justify-content-center h2 text-muted my-5">
          0 {t('search_result.page_number_unit')}
        </div>
      );
    }

    return (
      <div className="d-flex align-items-center justify-content-between">
        <div className="text-nowrap">
          <span className="ms-3 fw-bold">
            {total} {t('search_result.hit_number_unit', 'hit')}
          </span>
          {took != null && (
            // blackout 70px rectangle in VRT
            <span
              data-vrt-blackout
              className="ms-3 text-muted d-inline-block"
              style={{ minWidth: '70px' }}
            >
              ({took}ms)
            </span>
          )}
        </div>
        {/* NOTE: The paging-size selector is intentionally removed for infinite
            scroll (Req 3.2). Do NOT restore it. */}
      </div>
    );
  },
);

SearchResultListHead.displayName = 'SearchResultListHead';

export const SearchPage = (): JSX.Element => {
  const { t } = useTranslation();
  const showPageLimitationL = useAtomValue(showPageLimitationLAtom);

  // The URL `?q=` is the single source of truth (free text + inline operators).
  // Parse it to hydrate the keyword box and the filter chips/panel;
  // searchInvokedHandler does the reverse.
  const keyword = useSearchKeyword();
  const parsedQuery = useMemo(() => parseSearchQuery(keyword), [keyword]);
  const setSearchKeyword = useSetSearchKeyword();

  const disableUserPages = useAtomValue(disableUserPagesAtom);
  const isAttachmentSearchEnabled = useAtomValue(
    isAttachmentFullTextSearchEnabledAtom,
  );

  const [selectedTarget, setSelectedTarget] = useState<SearchTarget>('all');
  const target: SearchTarget = isAttachmentSearchEnabled
    ? selectedTarget
    : 'pages';

  // Fixed chunk size for the whole search session (no user-facing selector).
  // Floor to the default when misconfigured (<= 0, which `??` does not catch) so
  // the fetch, the merge, and the result-window guard all use the same value.
  const chunkSize =
    showPageLimitationL != null && showPageLimitationL > 0
      ? showPageLimitationL
      : DEFAULT_SEARCH_CHUNK_SIZE;

  const [configurationsByControl, setConfigurationsByControl] = useState<
    Partial<ISearchConfigurations>
  >({});
  const [isCollapsed, setIsCollapsed] = useState<boolean>(false);
  const [selectedCount, setSelectedCount] = useState(0);

  const selectAllControlRef = useRef<ISelectableAndIndeterminatable | null>(
    null,
  );
  const searchPageBaseRef = useRef<
    (ISelectableAll & IReturnSelectedPageIds & IResettableAfterMutation) | null
  >(null);

  const isAttachmentsTarget = target === 'attachments';
  const isAllTarget = target === 'all';

  // Both searches are always called; the one not selected gets a null key.
  // "all" and "pages" share the page search's key, so switching between them
  // does not refetch it.
  const {
    pageSearchKeyword,
    pageSearchConfigurations,
    attachmentQuery,
    attachmentSearchQuery,
    attachmentChunkSize,
  } = toSearchInputs(keyword, configurationsByControl, chunkSize);
  const pageSwr = useSWRINFxSearch(
    isAttachmentsTarget ? null : pageSearchKeyword,
    null,
    pageSearchConfigurations,
  );
  // useSWRInfinite returns a fresh object every render; destructure its stable
  // members so the callbacks below keep stable identities (and their memoized
  // consumers, e.g. searchControl, are not recomputed on every append).
  const {
    data: pageData,
    setSize: setPageSize,
    mutate: mutatePageSearch,
  } = pageSwr;

  // Accumulated, render-ready result derived from the infinite-scroll chunks.
  const merged = useMemo(
    () => mergeInfiniteSearchResult(pageData, chunkSize),
    [pageData, chunkSize],
  );

  const attachmentSwr = useSWRINFxAttachmentSearch(
    isAttachmentsTarget ? attachmentSearchQuery : null,
    attachmentChunkSize,
  );
  const {
    data: attachmentData,
    setSize: setAttachmentSize,
    mutate: mutateAttachmentSearch,
  } = attachmentSwr;
  const mergedAttachments = useMemo(
    () =>
      mergeInfiniteAttachmentSearchResult(attachmentData, attachmentChunkSize),
    [attachmentData, attachmentChunkSize],
  );

  const activeSwr = isAttachmentsTarget ? attachmentSwr : pageSwr;
  const {
    error: activeError,
    size: activeSize,
    setSize: setActiveSize,
  } = activeSwr;
  const hasError = activeError != null;

  const attachmentHitsContext = useMemo<AttachmentHitsContext>(
    () => ({
      query: attachmentQuery,
      groupOf: groupPageIdsForAttachmentHits(
        isAttachmentsTarget
          ? (attachmentData ?? []).map((chunk) => chunk.data)
          : (pageData ?? []).map((chunk) => chunk.data),
      ),
    }),
    [attachmentQuery, isAttachmentsTarget, attachmentData, pageData],
  );
  const renderAttachmentMatchButton = useCallback(
    (page: IPageWithSearchMeta) => (
      <AttachmentMatchButton page={page} context={attachmentHitsContext} />
    ),
    [attachmentHitsContext],
  );
  const renderAttachmentPreviewTabs = useCallback(
    (page: IPageWithSearchMeta, body: ReactNode) => (
      <AttachmentPreviewTabs
        page={page}
        body={body}
        context={attachmentHitsContext}
        defaultTab={isAttachmentsTarget ? 'attachments' : 'body'}
      />
    ),
    [attachmentHitsContext, isAttachmentsTarget],
  );

  // Elasticsearch rejects a query whose `limit + offset` exceeds
  // `max_result_window` (default 10000). The next chunk's offset is
  // `loadedChunks * limit`, so stop before requesting one that would exceed the
  // window — otherwise scrolling to the cap fails on every further attempt.
  const loadedChunks = pageData?.length ?? 0;
  const reachedResultWindowLimit =
    (loadedChunks + 1) * chunkSize > ES_MAX_RESULT_WINDOW;
  // The attachments-only search can return an empty chunk that is not the
  // last one, so only its end stops the loading.
  const hasLoadedAll = isAttachmentsTarget
    ? mergedAttachments.isReachingEnd
    : merged.isReachingEnd || reachedResultWindowLimit;

  const renderAttachmentResultList = useCallback(
    (
      listProps: Omit<
        ComponentProps<typeof AttachmentResultList>,
        'hasLoadedAll'
      >,
    ) => <AttachmentResultList {...listProps} hasLoadedAll={hasLoadedAll} />,
    [hasLoadedAll],
  );

  // Re-request the current size instead of calling `mutate()`: an
  // argument-less `mutate()` force-revalidates EVERY loaded chunk, whereas
  // `setSize` revalidates with the cached data, so only the chunk without a
  // cache entry — the failed one — is fetched again (A-4).
  const onRetry = useCallback(() => {
    setActiveSize(activeSize);
  }, [setActiveSize, activeSize]);

  // Apply a single-row rename / delete to the cached chunks in place (A-1).
  // Revalidating instead would re-fetch every loaded chunk for one row.
  const itemMutatedHandler = useCallback(
    (mutation: SearchItemMutation) => {
      mutateSearchInfiniteChunks(mutatePageSearch, (chunk) =>
        applySearchItemMutation(chunk, mutation),
      );
    },
    [mutatePageSearch],
  );

  // Identity of the current search. Derived WITHOUT offset/size/pageIndex so it
  // stays stable across infinite-scroll appends and changes only on a new
  // search / sort / filter change (Req 7.1), or on a switch to or from
  // "attachments only" (whose list differs; "all" and "pages" share one).
  const resetKey = useMemo(() => {
    const { sort, order, includeTrashPages, includeUserPages } =
      configurationsByControl;
    return JSON.stringify({
      keyword: keyword ?? '',
      isAttachmentsTarget,
      sort: sort ?? SORT_AXIS.RELATION_SCORE,
      order: order ?? SORT_ORDER.DESC,
      includeTrashPages: includeTrashPages ?? false,
      includeUserPages: includeUserPages ?? false,
    });
  }, [keyword, configurationsByControl, isAttachmentsTarget]);

  const setAttachmentPreviewFocus = useSetAtom(attachmentPreviewFocusAtom);
  const setAttachmentHitsModal = useSetAtom(attachmentHitsModalAtom);
  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey is the sole trigger — empty the preview focus and the modal only when the search identity changes
  useEffect(() => {
    setAttachmentPreviewFocus(null);
    setAttachmentHitsModal(null);
  }, [resetKey, setAttachmentPreviewFocus, setAttachmentHitsModal]);

  const { mutate: mutateCache } = useSWRConfig();
  const searchInvokedHandler = useCallback(
    (newKeyword: string, newConfigurations: Partial<ISearchConfigurations>) => {
      // Filters travel via the URL (`?q=`), not this filters config — the SWR call always
      // sources them from the parsed query, so we don't retain them here.
      const { filters: _filters, ...configWithoutFilters } = newConfigurations;
      setConfigurationsByControl(configWithoutFilters);

      // Serialize free text + filters into `?q=`. A new keyword pushes (a fresh
      // search in history); a filter/sort-only change replaces (no history spam).
      const q = buildSearchQuery(
        newKeyword,
        newConfigurations.filters ?? createEmptyFilterState(),
      );
      // Normalize both sides so an internal-whitespace-only difference is not
      // misread as a new keyword.
      const isNewKeyword = normalizeKeyword(newKeyword) !== parsedQuery.keyword;
      setSearchKeyword(q, { replace: !isNewKeyword });

      // Discard the accumulation and reload from the first chunk (Req 7.1).
      // `mutate()` forces a refetch even when the SWR key is unchanged, so
      // re-running the identical keyword/conditions still refreshes results.
      if (isAttachmentsTarget) {
        setAttachmentSize(1);
        mutateAttachmentSearch();
      } else {
        setPageSize(1);
        mutatePageSearch();
      }
      // Cleared on every target, so switching to "all" later shows no stale
      // hits (design.md, sequence 1 Key decisions).
      void refreshAttachmentHits();
      // The unselected search has a null key, so its own `mutate()` does
      // nothing; drop its chunks so a later switch refetches them (design.md,
      // SearchPage).
      // Filtered `mutate` skips the combined `$inf$` entry, which would still
      // render the old list and, within the dedupe window, reuse the old
      // request; clear it by its own key (no hook is mounted on it, so the
      // default revalidation only drops the dedupe state).
      const unselectedKeyHead = isAttachmentsTarget
        ? PAGE_SEARCH_KEY_HEAD
        : ATTACHMENT_SEARCH_KEY_HEAD;
      void mutateCache(
        (key) => Array.isArray(key) && key[0] === unselectedKeyHead,
        undefined,
        { revalidate: false },
      );
      // Built for the keyword and configurations just set, not the render's
      // own: a new keyword would otherwise clear the previous keyword's entry.
      const unselectedInfiniteKey = serializeInfiniteKey(
        !isAttachmentsTarget,
        toSearchInputs(q, configWithoutFilters, chunkSize),
      );
      if (unselectedInfiniteKey !== NULL_INFINITE_KEY) {
        void mutateCache(unselectedInfiniteKey, undefined);
      }
      // The same keyword keeps `resetKey`, so the pinned attachment would
      // otherwise stay first even if it no longer matches.
      setAttachmentPreviewFocus((focus) =>
        focus == null ? focus : { ...focus, pinned: null },
      );
    },
    [
      setSearchKeyword,
      parsedQuery.keyword,
      isAttachmentsTarget,
      setAttachmentSize,
      mutateAttachmentSearch,
      setPageSize,
      mutatePageSearch,
      mutateCache,
      chunkSize,
      setAttachmentPreviewFocus,
    ],
  );

  const selectAllCheckboxChangedHandler = useCallback((isChecked: boolean) => {
    const instance = searchPageBaseRef.current;

    if (instance == null) {
      return;
    }

    if (isChecked) {
      instance.selectAll();
    } else {
      instance.deselectAll();
    }

    // update selected count
    setSelectedCount(instance.getSelectedPageIds?.().size ?? 0);
  }, []);

  const selectedPagesByCheckboxesChangedHandler = useCallback(
    (selectedCount: number, totalCount: number) => {
      const instance = selectAllControlRef.current;

      if (instance == null) {
        return;
      }

      if (selectedCount === 0) {
        instance.deselect();
      } else if (selectedCount === totalCount) {
        instance.select();
      } else {
        setIsCollapsed(true);
        instance.setIndeterminate();
      }

      // update selected count
      setSelectedCount(selectedCount);
    },
    [],
  );

  const initialSearchConditions: Partial<ISearchConditions> = useMemo(() => {
    return {
      // Box shows free text only; the panel/chips hydrate from the parsed filters.
      keyword: parsedQuery.keyword,
      filters: parsedQuery.filters,
      limit: DEFAULT_SEARCH_CHUNK_SIZE,
    };
  }, [parsedQuery]);

  // Post-delete reset (Req 5.3 / 7.2): discard the accumulation and reload from
  // the first chunk, then clear the selection AND the right-pane preview.
  // Order matters — reset the size to 1 BEFORE revalidating so the first-chunk
  // re-fetch is not raced by a mutate() against the stale (larger) size.
  // `resetAfterMutation()` (not a bare `deselectAll()` + `setSelectedCount(0)`)
  // also clears the preview and tells `selectAllControlRef` to deselect via
  // `onSelectedPagesByCheckboxesChanged` — a bare `setSelectedCount(0)` updated
  // only local state and left the header checkbox visually checked (A-3 / A-7).
  const deleteCompletedHandler = useCallback(() => {
    setPageSize(1);
    mutatePageSearch();
    searchPageBaseRef.current?.resetAfterMutation();
  }, [setPageSize, mutatePageSearch]);

  // for bulk deletion — target every accumulated page across appends. Selection
  // of only the loaded-and-selected pages is handled inside the hook (Req 5.1).
  const deleteAllButtonClickedHandler = usePageDeleteModalForBulkDeletion(
    merged.pages,
    searchPageBaseRef,
    deleteCompletedHandler,
  );

  const extraControls = useMemo(() => {
    return (
      <NotAvailableForGuest>
        <NotAvailableForReadOnlyUser>
          <button
            type="button"
            className={`${isCollapsed ? 'active' : ''} btn btn-muted-danger d-flex align-items-center ms-2`}
            aria-expanded="false"
            onClick={() => {
              setIsCollapsed(!isCollapsed);
            }}
          >
            <span className="material-symbols-outlined fs-5">delete</span>
            <span
              className={`material-symbols-outlined me-1 ${isCollapsed ? 'rotate-180' : ''}`}
            >
              keyboard_arrow_down
            </span>
          </button>
        </NotAvailableForReadOnlyUser>
      </NotAvailableForGuest>
    );
  }, [isCollapsed]);

  const collapseContents = useMemo(() => {
    return (
      <NotAvailableForGuest>
        <NotAvailableForReadOnlyUser>
          <div className="d-flex align-items-center py-2">
            <div className="ms-4">
              <OperateAllControl
                inputId="cb-select-all"
                inputClassName="form-check-input"
                ref={selectAllControlRef}
                isCheckboxDisabled={merged.isEmpty}
                onCheckboxChanged={selectAllCheckboxChangedHandler}
              >
                <label
                  className="form-check-label ms-2"
                  htmlFor="cb-select-all"
                >
                  {t('search_result.select_all')}
                </label>
              </OperateAllControl>
            </div>

            {/* Select-all covers only the loaded results (Req 4.7). */}
            <span className="ms-3 text-muted text-nowrap">
              {t('search_result.selected_count_of_loaded', {
                selectedCount,
                loadedCount: merged.pages.length,
              })}
            </span>

            <button
              type="button"
              className="ms-3 open-delete-modal-button btn btn-outline-danger d-flex align-items-center"
              disabled={selectedCount === 0}
              onClick={deleteAllButtonClickedHandler}
            >
              <span className="material-symbols-outlined fs-5">delete</span>
              {t('search_result.delete_selected_pages')}
            </button>
          </div>
        </NotAvailableForReadOnlyUser>
      </NotAvailableForGuest>
    );
  }, [
    deleteAllButtonClickedHandler,
    merged.isEmpty,
    merged.pages.length,
    selectAllCheckboxChangedHandler,
    selectedCount,
    t,
  ]);

  const searchControl = useMemo(() => {
    return (
      <>
        <SearchControl
          isEnableSort
          isEnableFilter
          disableUserPages={disableUserPages}
          initialSearchConditions={initialSearchConditions}
          onSearchInvoked={searchInvokedHandler}
          leadingControl={
            isAttachmentSearchEnabled ? (
              <SearchTargetDropdown
                value={target}
                onChange={setSelectedTarget}
              />
            ) : undefined
          }
          // No bulk operations on "attachments only" (Req 1.10).
          extraControls={isAttachmentsTarget ? null : extraControls}
          collapseContents={isAttachmentsTarget ? undefined : collapseContents}
          isCollapsed={isCollapsed}
          isSortDisabled={isAttachmentsTarget}
        />
        {/* Outside the collapsible panel, which hides it while closed. Holds the
            selected count only, so loading more results is not announced. */}
        <span role="status" className="visually-hidden">
          {t('search_result.selected_count', { selectedCount })}
        </span>
      </>
    );
  }, [
    extraControls,
    collapseContents,
    initialSearchConditions,
    isAttachmentSearchEnabled,
    isAttachmentsTarget,
    isCollapsed,
    disableUserPages,
    searchInvokedHandler,
    selectedCount,
    t,
    target,
  ]);

  const searchResultListHead = useMemo(() => {
    // The attachments-only search has no count; only its empty end says "0".
    if (isAttachmentsTarget) {
      return mergedAttachments.isEmpty && mergedAttachments.isReachingEnd ? (
        <SearchResultListHead total={0} />
      ) : (
        <></>
      );
    }
    // While the first chunk is still loading there is no meta yet; render
    // nothing so the "0 hits" message is not shown prematurely.
    if (pageData == null) {
      return <></>;
    }
    return <SearchResultListHead total={merged.total} took={merged.took} />;
  }, [
    isAttachmentsTarget,
    mergedAttachments.isEmpty,
    mergedAttachments.isReachingEnd,
    pageData,
    merged.total,
    merged.took,
  ]);

  return (
    <>
      <SearchPageBase
        className={styles['search-page']}
        ref={searchPageBaseRef}
        pages={isAttachmentsTarget ? mergedAttachments.pages : merged.pages}
        searchingKeyword={parsedQuery.keyword}
        resetKey={resetKey}
        onSelectedPagesByCheckboxesChanged={
          selectedPagesByCheckboxesChangedHandler
        }
        // Update THIS active useSWRInfinite response after a single-row rename /
        // delete — the global mutateSearching() cannot reach it (A-1).
        onItemMutated={itemMutatedHandler}
        // Components
        searchControl={searchControl}
        searchResultListHead={searchResultListHead}
        infiniteScroll={{
          swrInfiniteResponse: activeSwr,
          hasLoadedAll,
          hasError,
          onRetry,
        }}
        renderRowAside={isAllTarget ? renderAttachmentMatchButton : undefined}
        renderPreviewBody={
          isAllTarget || isAttachmentsTarget
            ? renderAttachmentPreviewTabs
            : undefined
        }
        renderResultList={
          isAttachmentsTarget ? renderAttachmentResultList : undefined
        }
      />
      {(isAllTarget || isAttachmentsTarget) && (
        <AttachmentHitsModal context={attachmentHitsContext} />
      )}
    </>
  );
};
