export type ISearchHistory = {
  _id: string;
  keyword: string;
  // Revived into a Date by the client's search-history API. The client keeps the server's order and
  // orders by this only to put back a history whose delete failed
  lastSearchedAt: Date;
};

export type RecordSearchHistoryRequestBody = { keyword: string };
export type ListSearchHistoriesResponseBody = {
  searchHistories: ISearchHistory[];
};
export type RecordSearchHistoryResponseBody = { searchHistory: ISearchHistory };
