import type {
  IFacetedSearchResult,
  IPageWithSearchMeta,
} from '~/interfaces/search';

export type MergedAttachmentSearchResult = {
  readonly pages: IPageWithSearchMeta[];
  readonly isEmpty: boolean;
  readonly isReachingEnd: boolean;
};

// Unlike mergeInfiniteSearchResult, this never reads `meta.total`: it is null
// for facet=attachments, so the end is judged by the last chunk's hitsCount.
export const mergeInfiniteAttachmentSearchResult = (
  chunks: readonly IFacetedSearchResult[] | undefined,
  limit: number,
): MergedAttachmentSearchResult => {
  if (chunks == null) {
    return { pages: [], isEmpty: false, isReachingEnd: false };
  }

  // Offset paging can return a page in two chunks when results shift between
  // fetches; rows are keyed by page ID, so keep the first occurrence.
  const seenPageIds = new Set<string>();
  const pages = chunks
    .flatMap((chunk) => chunk.data)
    .filter((page) => {
      if (seenPageIds.has(page.data._id)) {
        return false;
      }
      seenPageIds.add(page.data._id);
      return true;
    });

  const lastChunk = chunks[chunks.length - 1];

  return {
    pages,
    isEmpty: chunks.length > 0 && pages.length === 0,
    isReachingEnd: lastChunk != null && lastChunk.meta.hitsCount < limit,
  };
};
