import { type JSX, useCallback } from 'react';
import { UserPicture } from '@growi/ui/dist/components';
import { useDebounce } from 'usehooks-ts';

import { useSWRxSearch } from '~/stores/search';

import type { GetItemProps } from '../interfaces/downshift';
import { getSearchMethodMenuItemCount } from '../utils/search-menu-index';
import { SearchMenuItem } from './SearchMenuItem';
import { SearchResultPagePath } from './SearchResultPagePath';

type Props = {
  activeIndex: number | null;
  searchKeyword: string;
  getItemProps: GetItemProps;
};
export const SearchResultMenuItem = (props: Props): JSX.Element => {
  const { activeIndex, searchKeyword, getItemProps } = props;

  const debouncedKeyword = useDebounce(searchKeyword, 500);

  const isEmptyKeyword = searchKeyword.trim().length === 0;

  const { data: searchResult, isLoading } = useSWRxSearch(
    isEmptyKeyword ? null : debouncedKeyword,
    null,
    { limit: 10 },
  );

  /**
   *  SearchMenu is a combination of a list of SearchMethodMenuItem and SearchResultMenuItem (this component).
   *  The starting index of SearchResultMenuItem follows the number of SearchMethodMenuItem entries, which depends on the searchKeyword.
   */
  const getFiexdIndex = useCallback(
    (index: number) => getSearchMethodMenuItemCount(searchKeyword) + index,
    [searchKeyword],
  );

  if (isLoading) {
    return (
      <>
        <div className="border-top mt-2 mb-2" />
        Searching...
      </>
    );
  }

  if (
    isEmptyKeyword ||
    searchResult == null ||
    searchResult.data.length === 0
  ) {
    return <></>;
  }

  return (
    <div>
      <div className="border-top mt-2 mb-2" />
      {searchResult?.data.map((item, index) => (
        <SearchMenuItem
          key={item.data._id}
          index={getFiexdIndex(index)}
          isActive={getFiexdIndex(index) === activeIndex}
          getItemProps={getItemProps}
          item={{ type: 'navigate', url: item.data._id }}
        >
          <UserPicture user={item.data.creator} />

          <SearchResultPagePath path={item.data.path} className="ms-3" />

          <span className="text-body-tertiary ms-2 d-flex justify-content-center align-items-center flex-shrink-0">
            <span className="material-symbols-outlined fs-6 p-0">
              footprint
            </span>
            <span className="fs-6">{item.data.seenUsers.length}</span>
          </span>
        </SearchMenuItem>
      ))}
    </div>
  );
};
