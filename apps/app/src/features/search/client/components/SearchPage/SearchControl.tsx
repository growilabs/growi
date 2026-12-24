import React, {
  type JSX,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Collapse } from 'reactstrap';

import { SORT_AXIS, SORT_ORDER } from '~/interfaces/search';
import type { ISearchConditions, ISearchConfigurations } from '~/stores/search';

import {
  createEmptyFilterState,
  isSameFilterState,
  type SearchFilterState,
  sanitizeFilterState,
} from '../../utils/search-query';
import { SearchFilterChips } from './SearchFilterChips';
import { SearchFilterDropdown } from './SearchFilterDropdown';
import { SearchModalTriggerinput } from './SearchModalTriggerinput';
import { SearchOptionModalLazyLoaded } from './SearchOptionModal';
import SortControl from './SortControl';

type Props = {
  isEnableSort: boolean;
  isEnableFilter: boolean;
  disableUserPages: boolean;
  initialSearchConditions: Partial<ISearchConditions>;

  onSearchInvoked?: (
    keyword: string,
    configurations: Partial<ISearchConfigurations>,
  ) => void;

  extraControls: React.ReactNode;

  collapseContents?: React.ReactNode;
  isCollapsed?: boolean;

  leadingControl?: React.ReactNode;
  isSortDisabled?: boolean;
};

const SearchControl = React.memo((props: Props): JSX.Element => {
  const {
    isEnableSort,
    isEnableFilter,
    disableUserPages,
    initialSearchConditions,
    onSearchInvoked,
    extraControls,
    collapseContents,
    isCollapsed,
    leadingControl,
    isSortDisabled,
  } = props;

  const keywordOnInit = initialSearchConditions.keyword ?? '';

  const [keyword, setKeyword] = useState(keywordOnInit);
  const [sort, setSort] = useState<SORT_AXIS>(
    initialSearchConditions.sort ?? SORT_AXIS.RELATION_SCORE,
  );
  const [order, setOrder] = useState<SORT_ORDER>(
    initialSearchConditions.order ?? SORT_ORDER.DESC,
  );
  const [includeUserPages, setIncludeUserPages] = useState(
    initialSearchConditions.includeUserPages ?? false,
  );
  const [includeTrashPages, setIncludeTrashPages] = useState(
    initialSearchConditions.includeTrashPages ?? false,
  );
  const [filters, setFilters] = useState<SearchFilterState>(
    initialSearchConditions.filters ?? createEmptyFilterState(),
  );
  const [isFileterOptionModalShown, setIsFileterOptionModalShown] =
    useState(false);

  // Stable, always-visible target used to catch keyboard focus when the filter
  // chip bar removes its last chip and unmounts (which would otherwise drop
  // focus to <body>). The search trigger input is present on every viewport, so
  // it works regardless of input modality — unlike the desktop-only Filters button.
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Every control change re-runs the search with the full configuration. This
  // helper assembles that payload from current state so each handler only passes
  // the field it changed. The changed value must be passed as an override rather
  // than read back from state, since the state setter has not applied yet.
  const invokeSearch = useCallback(
    (nextKeyword: string, overrides?: Partial<ISearchConfigurations>) => {
      onSearchInvoked?.(nextKeyword, {
        sort,
        order,
        includeUserPages,
        includeTrashPages,
        filters,
        ...overrides,
      });
    },
    [
      filters,
      includeTrashPages,
      includeUserPages,
      onSearchInvoked,
      order,
      sort,
    ],
  );

  const searchBySearchControlHandler = useCallback(
    (newKeyword: string) => {
      setKeyword(newKeyword);
      invokeSearch(newKeyword);
    },
    [invokeSearch],
  );

  const changeSortHandler = useCallback(
    (nextSort: SORT_AXIS, nextOrder: SORT_ORDER) => {
      setSort(nextSort);
      setOrder(nextOrder);
      invokeSearch(keyword, { sort: nextSort, order: nextOrder });
    },
    [invokeSearch, keyword],
  );

  const changeIncludeUserPagesHandler = useCallback(
    (include: boolean) => {
      setIncludeUserPages(include);
      invokeSearch(keyword, { includeUserPages: include });
    },
    [invokeSearch, keyword],
  );

  const changeIncludeTrashPagesHandler = useCallback(
    (include: boolean) => {
      setIncludeTrashPages(include);
      invokeSearch(keyword, { includeTrashPages: include });
    },
    [invokeSearch, keyword],
  );

  const changeFiltersHandler = useCallback(
    (newFilters: SearchFilterState) => {
      const sanitized = sanitizeFilterState(newFilters);
      setFilters(sanitized);
      invokeSearch(keyword, { filters: sanitized });
    },
    [invokeSearch, keyword],
  );

  // One search with everything cleared; see design.md (SearchFilterDropdown).
  const clearAllFiltersHandler = useCallback(() => {
    const emptyFilters = createEmptyFilterState();
    setFilters(emptyFilters);
    setIncludeUserPages(false);
    setIncludeTrashPages(false);
    invokeSearch(keyword, {
      filters: emptyFilters,
      includeUserPages: false,
      includeTrashPages: false,
    });
  }, [invokeSearch, keyword]);

  useEffect(() => {
    setKeyword(keywordOnInit);
  }, [keywordOnInit]);

  // Re-seed filters when the URL-derived state changes (reload, back/forward, a
  // hand-typed operator). Guarded so our own round-trip — which re-parses to the
  // same values — is a no-op rather than a loop.
  const filtersOnInit = initialSearchConditions.filters;
  useEffect(() => {
    const next = filtersOnInit ?? createEmptyFilterState();
    setFilters((prev) => (isSameFilterState(prev, next) ? prev : next));
  }, [filtersOnInit]);

  return (
    <div className="shadow-sm">
      {/* ps-sidebar leaves room for the fixed drawer toggler */}
      <div className="grw-search-page-nav d-flex py-3 align-items-center ps-sidebar">
        <div className="flex-grow-1 me-4 ms-4 ms-md-2 ms-xl-4">
          <SearchModalTriggerinput
            ref={searchInputRef}
            keywordOnInit={keyword}
            onSearchInvoked={searchBySearchControlHandler}
          />
        </div>
      </div>
      {/* TODO: replace the following elements deleteAll button , relevance button and include specificPath button component */}
      <div
        className={`search-control d-flex align-items-center row-gap-1 pt-0 pb-3 pb-md-2 px-md-4 px-3 border-bottom border-gray${
          leadingControl != null ? ' flex-wrap' : ''
        }${isEnableFilter ? ' position-relative' : ''}`}
      >
        {/* Below lg this takes a full line and pushes the other controls to the next one (design.md, SearchControl) */}
        {leadingControl != null && (
          <div className="col-12 col-lg-auto me-lg-3">{leadingControl}</div>
        )}
        {/* sort option */}
        {isEnableSort && (
          <div className="flex-grow-1">
            <SortControl
              sort={isSortDisabled ? SORT_AXIS.RELATION_SCORE : sort}
              order={isSortDisabled ? SORT_ORDER.DESC : order}
              onChange={changeSortHandler}
              disabled={isSortDisabled}
            />
          </div>
        )}
        {/* filter option */}
        {isEnableFilter && (
          <>
            <div className="d-lg-none">
              <button
                type="button"
                className="btn"
                onClick={() => setIsFileterOptionModalShown(true)}
              >
                <span className="material-symbols-outlined">tune</span>
              </button>
            </div>
            <div className="d-none d-lg-block ms-2">
              <SearchFilterDropdown
                filters={filters}
                onFiltersChange={changeFiltersHandler}
                disableUserPages={disableUserPages}
                includeUserPages={includeUserPages}
                includeTrashPages={includeTrashPages}
                onIncludeUserPagesChange={changeIncludeUserPagesHandler}
                onIncludeTrashPagesChange={changeIncludeTrashPagesHandler}
              />
            </div>
          </>
        )}

        {extraControls}
      </div>

      {isEnableFilter && (
        <SearchFilterChips
          filters={filters}
          onChange={changeFiltersHandler}
          includeUserPages={includeUserPages && !disableUserPages}
          includeTrashPages={includeTrashPages}
          onIncludeUserPagesChange={changeIncludeUserPagesHandler}
          onIncludeTrashPagesChange={changeIncludeTrashPagesHandler}
          onClearAll={clearAllFiltersHandler}
          fallbackFocusRef={searchInputRef}
        />
      )}

      {collapseContents != null && (
        <Collapse isOpen={isCollapsed}>{collapseContents}</Collapse>
      )}

      <SearchOptionModalLazyLoaded
        isOpen={isFileterOptionModalShown || false}
        onClose={() => setIsFileterOptionModalShown(false)}
        disableUserPages={disableUserPages}
        includeUserPages={includeUserPages}
        includeTrashPages={includeTrashPages}
        onIncludeUserPagesSwitched={changeIncludeUserPagesHandler}
        onIncludeTrashPagesSwitched={changeIncludeTrashPagesHandler}
        isEnableFilter={isEnableFilter}
        filters={filters}
        onFiltersChange={changeFiltersHandler}
      />
    </div>
  );
});

SearchControl.displayName = 'SearchControl';

export default SearchControl;
