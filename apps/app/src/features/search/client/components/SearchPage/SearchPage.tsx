import React, {
  type JSX,
  type ReactNode,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAtomValue } from 'jotai';
import { useTranslation } from 'next-i18next';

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
  groupPageIdsForAttachmentHits,
  refreshAttachmentHits,
  type SearchTarget,
  SearchTargetDropdown,
} from '~/features/search-attachments/client';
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
  type ISearchConditions,
  type ISearchConfigurations,
  mutateSearchInfiniteChunks,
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

// The search runs off the raw `?q=` (which already carries the operators), so the
// structured filters are always empty here. Shared to keep the SWR key stable.
const EMPTY_FILTER_STATE = createEmptyFilterState();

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

  const swr = useSWRINFxSearch(keyword ?? '', null, {
    ...configurationsByControl,
    filters: EMPTY_FILTER_STATE,
    limit: chunkSize,
  });
  // useSWRInfinite returns a fresh object every render; destructure its stable
  // members so the callbacks below keep stable identities (and their memoized
  // consumers, e.g. searchControl, are not recomputed on every append).
  const { data: swrData, error: swrError, size, setSize, mutate } = swr;

  // Accumulated, render-ready result derived from the infinite-scroll chunks.
  const merged = useMemo(
    () => mergeInfiniteSearchResult(swrData, chunkSize),
    [swrData, chunkSize],
  );

  const hasError = swrError != null;

  // The same search term the page search sends (design.md, SearchPage).
  const attachmentQuery = createSearchQuery(
    keyword ?? '',
    EMPTY_FILTER_STATE,
    configurationsByControl.includeTrashPages ?? false,
    configurationsByControl.includeUserPages ?? false,
  );
  const attachmentHitsContext = useMemo<AttachmentHitsContext>(
    () => ({
      query: attachmentQuery,
      groupOf: groupPageIdsForAttachmentHits(
        (swrData ?? []).map((chunk) => chunk.data),
      ),
    }),
    [attachmentQuery, swrData],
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
        defaultTab="body"
      />
    ),
    [attachmentHitsContext],
  );
  const isAllTarget = target === 'all';

  // Elasticsearch rejects a query whose `limit + offset` exceeds
  // `max_result_window` (default 10000). The next chunk's offset is
  // `loadedChunks * limit`, so stop before requesting one that would exceed the
  // window — otherwise scrolling to the cap fails on every further attempt.
  const loadedChunks = swrData?.length ?? 0;
  const reachedResultWindowLimit =
    (loadedChunks + 1) * chunkSize > ES_MAX_RESULT_WINDOW;
  const hasLoadedAll = merged.isReachingEnd || reachedResultWindowLimit;

  // Re-request the current size instead of calling `mutate()`: an
  // argument-less `mutate()` force-revalidates EVERY loaded chunk, whereas
  // `setSize` revalidates with the cached data, so only the chunk without a
  // cache entry — the failed one — is fetched again (A-4).
  const onRetry = useCallback(() => {
    setSize(size);
  }, [setSize, size]);

  // Apply a single-row rename / delete to the cached chunks in place (A-1).
  // Revalidating instead would re-fetch every loaded chunk for one row.
  const itemMutatedHandler = useCallback(
    (mutation: SearchItemMutation) => {
      mutateSearchInfiniteChunks(mutate, (chunk) =>
        applySearchItemMutation(chunk, mutation),
      );
    },
    [mutate],
  );

  // Identity of the current search. Derived WITHOUT offset/size/pageIndex so it
  // stays stable across infinite-scroll appends and changes only on a new
  // search / sort / filter change (Req 7.1).
  const resetKey = useMemo(() => {
    const { sort, order, includeTrashPages, includeUserPages } =
      configurationsByControl;
    return JSON.stringify({
      keyword: keyword ?? '',
      sort: sort ?? SORT_AXIS.RELATION_SCORE,
      order: order ?? SORT_ORDER.DESC,
      includeTrashPages: includeTrashPages ?? false,
      includeUserPages: includeUserPages ?? false,
    });
  }, [keyword, configurationsByControl]);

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
      setSize(1);
      mutate();
      // Cleared on every target, so switching to "all" later shows no stale
      // hits (design.md, sequence 1 Key decisions).
      void refreshAttachmentHits();
    },
    [setSearchKeyword, setSize, mutate, parsedQuery.keyword],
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
    setSize(1);
    mutate();
    searchPageBaseRef.current?.resetAfterMutation();
  }, [setSize, mutate]);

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
          extraControls={extraControls}
          collapseContents={collapseContents}
          isCollapsed={isCollapsed}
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
    isCollapsed,
    disableUserPages,
    searchInvokedHandler,
    selectedCount,
    t,
    target,
  ]);

  const searchResultListHead = useMemo(() => {
    // While the first chunk is still loading there is no meta yet; render
    // nothing so the "0 hits" message is not shown prematurely.
    if (swr.data == null) {
      return <></>;
    }
    return <SearchResultListHead total={merged.total} took={merged.took} />;
  }, [swr.data, merged.total, merged.took]);

  return (
    <>
      <SearchPageBase
        className={styles['search-page']}
        ref={searchPageBaseRef}
        pages={merged.pages}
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
          swrInfiniteResponse: swr,
          hasLoadedAll,
          hasError,
          onRetry,
        }}
        renderRowAside={isAllTarget ? renderAttachmentMatchButton : undefined}
        renderPreviewBody={
          isAllTarget ? renderAttachmentPreviewTabs : undefined
        }
      />
      {isAllTarget && <AttachmentHitsModal context={attachmentHitsContext} />}
    </>
  );
};
