import { type JSX, useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Downshift, {
  type DownshiftState,
  type StateChangeOptions,
} from 'downshift';
import { useAtomValue } from 'jotai';
import { useTranslation } from 'next-i18next';
import { Modal, ModalBody } from 'reactstrap';

import { toastError } from '~/client/util/toastr';
import type { ISearchHistory } from '~/features/search/interfaces/search-history';
import { toSearchHistoryKeyword } from '~/features/search/utils/search-history-keyword';
import { useCurrentUser } from '~/states/global';
import { useCurrentPagePath } from '~/states/page';
import { useSetSearchKeyword } from '~/states/search';
import { isSearchScopeChildrenAsDefaultAtom } from '~/states/server-configurations';

import type { DownshiftItem } from '../interfaces/downshift';
import { recordSearchHistory } from '../services/record-search-history';
import {
  useSearchModalActions,
  useSearchModalStatus,
} from '../states/modal/search';
import {
  SEARCH_HISTORY_DISPLAY_LIMIT,
  useSWRxSearchHistories,
} from '../stores/search-history';
import {
  getSearchMethodMenuItemCount,
  nextHighlightedIndexAfterDelete,
  resolveHighlightedHistory,
} from '../utils/search-menu-index';
import { SearchForm } from './SearchForm';
import { SearchHelp } from './SearchHelp';
import { SearchHistoryMenuItems } from './SearchHistoryMenuItems';
import { SearchMethodMenuItem } from './SearchMethodMenuItem';
import { SearchResultMenuItem } from './SearchResultMenuItem';

// Pages whose search modal neither records nor shows search history
const SEARCH_HISTORY_DISABLED_PATHNAMES: readonly string[] = [
  '/_private-legacy-pages',
];

type Props = {
  isSearchHistoryEnabled: boolean;
  onSearch: (keyword: string) => void;
  onRecordSearch: (keyword: string) => void;
};

const SearchModalSubstance = (props: Props): JSX.Element => {
  const { isSearchHistoryEnabled, onSearch, onRecordSearch } = props;

  const searchModalData = useSearchModalStatus();

  // Start from the given keyword so the first render does not briefly show the history section
  const [searchInput, setSearchInput] = useState(
    searchModalData?.searchKeyword ?? '',
  );
  const { close: closeSearchModal } = useSearchModalActions();
  const router = useRouter();
  const { t } = useTranslation('commons');

  // Mounted only while the modal is open, so each opening refetches the latest histories
  const {
    data: searchHistories,
    error: searchHistoriesError,
    remove: removeSearchHistory,
  } = useSWRxSearchHistories(isSearchHistoryEnabled);
  // SWR keeps the previous data when a revalidation fails, so the error must be checked too
  const visibleSearchHistories =
    searchInput.trim().length === 0 && searchHistoriesError == null
      ? (searchHistories ?? []).slice(0, SEARCH_HISTORY_DISPLAY_LIMIT)
      : [];
  const searchHistoryStartIndex = getSearchMethodMenuItemCount(searchInput);
  const searchHistoryCount = searchHistories?.length ?? 0;

  // The single delete path, shared by the delete button and the Delete key
  const handleDelete = (
    history: ISearchHistory,
    highlightedIndex: number | null,
    setHighlightedIndex: (index: number | null) => void,
  ) => {
    const deletedPosition = visibleSearchHistories.findIndex(
      (visible) => visible._id === history._id,
    );
    removeSearchHistory(history._id).catch(() => {
      // The history coming back shifts the rows below it, so a kept highlight could let
      // the Delete key delete a history the user did not choose (see research.md)
      setHighlightedIndex(null);
      toastError(t('search_history.delete_failed'));
    });
    setHighlightedIndex(
      nextHighlightedIndexAfterDelete(
        highlightedIndex,
        searchHistoryStartIndex + deletedPosition,
        searchHistoryStartIndex,
        Math.min(searchHistoryCount - 1, SEARCH_HISTORY_DISPLAY_LIMIT),
      ),
    );
  };

  const changeSearchTextHandler = useCallback((searchText: string) => {
    setSearchInput(searchText);
  }, []);

  const selectSearchMenuItemHandler = useCallback(
    async (selectedItem: DownshiftItem) => {
      if (selectedItem.type === 'search') {
        onSearch(selectedItem.keyword);
        closeSearchModal();
        return;
      }
      if (selectedItem.historyKeyword != null) {
        onRecordSearch(selectedItem.historyKeyword);
      }
      await router.push(selectedItem.url);
      closeSearchModal();
    },
    [closeSearchModal, onRecordSearch, onSearch, router],
  );

  const submitHandler = useCallback(() => {
    onSearch(searchInput);
    closeSearchModal();
  }, [closeSearchModal, onSearch, searchInput]);

  // Memoize stateReducer to prevent recreation on every render
  const stateReducer = useCallback(
    (
      state: DownshiftState<DownshiftItem>,
      changes: StateChangeOptions<DownshiftItem>,
    ) => {
      // Do not update highlightedIndex on mouse hover
      if (changes.type === Downshift.stateChangeTypes.itemMouseEnter) {
        return {
          ...changes,
          highlightedIndex: state.highlightedIndex,
        };
      }

      return changes;
    },
    [],
  );

  useEffect(() => {
    if (!searchModalData?.isOpened) {
      return;
    }
    if (searchModalData?.searchKeyword == null) {
      setSearchInput('');
    } else {
      setSearchInput(searchModalData.searchKeyword);
    }
  }, [searchModalData?.isOpened, searchModalData?.searchKeyword]);

  return (
    <ModalBody className="pb-2">
      <Downshift
        onSelect={selectSearchMenuItemHandler}
        stateReducer={stateReducer}
        defaultIsOpen
      >
        {({
          getRootProps,
          getInputProps,
          getItemProps,
          getMenuProps,
          highlightedIndex,
          setHighlightedIndex,
        }) => (
          <div {...getRootProps({}, { suppressRefError: true })}>
            <div className="text-muted d-flex justify-content-center align-items-center p-1">
              <span className="material-symbols-outlined fs-4 me-3">
                search
              </span>
              <SearchForm
                searchKeyword={searchInput}
                onChange={changeSearchTextHandler}
                onSubmit={submitHandler}
                getInputProps={getInputProps}
                onKeyDown={(e) => {
                  if (e.key !== 'Delete') {
                    return;
                  }
                  const history = resolveHighlightedHistory(
                    highlightedIndex,
                    searchHistoryStartIndex,
                    visibleSearchHistories,
                  );
                  if (history == null) {
                    return;
                  }
                  e.preventDefault();
                  if (e.repeat) {
                    return;
                  }
                  handleDelete(history, highlightedIndex, setHighlightedIndex);
                }}
              />
              <button
                type="button"
                className="btn border-0 d-flex justify-content-center p-0"
                onClick={closeSearchModal}
              >
                <span className="material-symbols-outlined fs-4 ms-3 py-0">
                  close
                </span>
              </button>
            </div>

            <ul {...getMenuProps()} className="list-unstyled m-0">
              <div className="border-top mt-2 mb-2" />
              <SearchMethodMenuItem
                activeIndex={highlightedIndex}
                searchKeyword={searchInput}
                getItemProps={getItemProps}
              />
              <SearchHistoryMenuItems
                histories={visibleSearchHistories}
                startIndex={searchHistoryStartIndex}
                activeIndex={highlightedIndex}
                getItemProps={getItemProps}
                onDelete={(history) =>
                  handleDelete(history, highlightedIndex, setHighlightedIndex)
                }
              />
              <SearchResultMenuItem
                activeIndex={highlightedIndex}
                searchKeyword={searchInput}
                getItemProps={getItemProps}
              />
              <div className="border-top mt-2 mb-2" />
            </ul>
          </div>
        )}
      </Downshift>
      <SearchHelp />
    </ModalBody>
  );
};

const SearchModal = (): JSX.Element => {
  const { isOpened, onSearchOverride } = useSearchModalStatus();
  const { close: closeSearchModal } = useSearchModalActions();

  const setSearchKeyword = useSetSearchKeyword();
  const isSearchScopeChildrenAsDefault = useAtomValue(
    isSearchScopeChildrenAsDefaultAtom,
  );
  const currentPagePath = useCurrentPagePath();
  const currentUser = useCurrentUser();
  const router = useRouter();
  const isSearchHistoryEnabled =
    currentUser != null &&
    !SEARCH_HISTORY_DISABLED_PATHNAMES.includes(router.pathname);

  const recordSearch = useCallback(
    (keyword: string) => {
      if (!isSearchHistoryEnabled) {
        return;
      }
      const historyKeyword = toSearchHistoryKeyword(keyword);
      if (historyKeyword == null) {
        return;
      }
      recordSearchHistory(historyKeyword);
    },
    [isSearchHistoryEnabled],
  );

  const searchHandler = useCallback(
    (keyword: string) => {
      // Record before the override and the prefix: below so neither affects the saved keyword
      recordSearch(keyword);

      // invoke override function if exists
      if (onSearchOverride != null) {
        onSearchOverride(keyword);
        return;
      }

      // Respect the admin setting: scope search to the current page tree by default
      const shouldScopeToChildren =
        isSearchScopeChildrenAsDefault && currentPagePath != null;
      const finalKeyword = shouldScopeToChildren
        ? `prefix:${currentPagePath} ${keyword}`
        : keyword;

      setSearchKeyword(finalKeyword);
    },
    [
      recordSearch,
      onSearchOverride,
      setSearchKeyword,
      isSearchScopeChildrenAsDefault,
      currentPagePath,
    ],
  );

  return (
    <Modal
      size="lg"
      isOpen={isOpened}
      toggle={closeSearchModal}
      data-testid="search-modal"
    >
      {isOpened && (
        <SearchModalSubstance
          isSearchHistoryEnabled={isSearchHistoryEnabled}
          onSearch={searchHandler}
          onRecordSearch={recordSearch}
        />
      )}
    </Modal>
  );
};

export default SearchModal;
