import type { JSX } from 'react';
import { useTranslation } from 'next-i18next';

import type { ISearchHistory } from '~/features/search/interfaces/search-history';

import type { GetItemProps } from '../interfaces/downshift';
import { SearchMenuItem } from './SearchMenuItem';

type Props = {
  /** Already sliced to SEARCH_HISTORY_DISPLAY_LIMIT, newest first. */
  histories: readonly ISearchHistory[];
  /** Downshift index of the first history row (right after the search method items). */
  startIndex: number;
  activeIndex: number | null;
  getItemProps: GetItemProps;
  onDelete: (history: ISearchHistory) => void;
};

export const SearchHistoryMenuItems = (props: Props): JSX.Element | null => {
  const { histories, startIndex, activeIndex, getItemProps, onDelete } = props;

  const { t } = useTranslation('commons');

  if (histories.length === 0) {
    return null;
  }

  return (
    <div>
      <div className="border-top mt-2 mb-2" />
      <div className="px-2 py-1 small text-body-tertiary">
        {t('search_history.title')}
      </div>
      {histories.map((history, i) => (
        <SearchMenuItem
          key={history._id}
          index={startIndex + i}
          isActive={startIndex + i === activeIndex}
          getItemProps={getItemProps}
          item={{ type: 'search', keyword: history.keyword }}
        >
          <span
            className="material-symbols-outlined fs-4 me-3 p-0"
            aria-hidden="true"
          >
            history
          </span>
          <span className="text-break me-auto">{history.keyword}</span>
          <button
            type="button"
            className="btn btn-link text-muted border-0 d-flex p-0 ms-2"
            tabIndex={-1}
            aria-label={t('search_history.delete_aria_label', {
              keyword: history.keyword,
            })}
            // Keep the focus in the search input so the menu stays usable
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              // Keep the click from reaching the item, which would select it
              e.stopPropagation();
              onDelete(history);
            }}
          >
            <span className="material-symbols-outlined fs-5" aria-hidden="true">
              close
            </span>
          </button>
        </SearchMenuItem>
      ))}
    </div>
  );
};
