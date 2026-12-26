import type SearchService from '../search';

/**
 * Full-text search with no viewer: `/growi search` is not tied to a GROWI user.
 */
export const searchAsGuest = (
  searchService: SearchService,
  keyword: string,
  paging: { limit: number; offset: number },
): ReturnType<SearchService['searchKeyword']> =>
  searchService.searchKeyword(keyword, null, null, null, paging);
