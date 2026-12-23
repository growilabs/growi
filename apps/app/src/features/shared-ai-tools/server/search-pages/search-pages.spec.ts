import type { IPageHasId, IUserHasId } from '@growi/core';
import { type MockProxy, mock } from 'vitest-mock-extended';

import { SearchDelegatorName } from '~/interfaces/named-query';
import { SORT_AXIS, SORT_ORDER } from '~/interfaces/search';
import type SearchService from '~/server/service/search';

import { searchPages, searchPagesInputSchema } from './search-pages';

vi.mock('~/utils/logger', () => ({
  default: () => ({
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
  }),
}));

const mocks = vi.hoisted(() => ({
  userGroupRelationFindAllMock: vi.fn(),
  externalUserGroupRelationFindAllMock: vi.fn(),
}));

vi.mock('~/server/models/user-group-relation', () => ({
  default: {
    findAllUserGroupIdsRelatedToUser: mocks.userGroupRelationFindAllMock,
  },
}));

vi.mock(
  '~/features/external-user-group/server/models/external-user-group-relation',
  () => ({
    default: {
      findAllUserGroupIdsRelatedToUser:
        mocks.externalUserGroupRelationFindAllMock,
    },
  }),
);

const user = mock<IUserHasId>({ _id: 'user1' });

const buildSearchService = (
  isElasticsearchEnabled = true,
): MockProxy<SearchService> => {
  const searchService = mock<SearchService>({ isElasticsearchEnabled });
  searchService.searchKeyword.mockResolvedValue([
    { data: [], meta: { total: 0, hitsCount: 0 } },
    SearchDelegatorName.DEFAULT,
  ]);
  searchService.formatSearchResult.mockResolvedValue({
    data: [],
    meta: { total: 0, hitsCount: 0 },
  });
  return searchService;
};

const defaultInput = searchPagesInputSchema.parse({ query: 'hello' });

describe('searchPagesInputSchema', () => {
  it('rejects a query longer than 500 characters', () => {
    expect(
      searchPagesInputSchema.safeParse({ query: 'a'.repeat(501) }).success,
    ).toBe(false);
  });
});

describe('searchPages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.userGroupRelationFindAllMock.mockResolvedValue([]);
    mocks.externalUserGroupRelationFindAllMock.mockResolvedValue([]);
  });

  it('returns search_unavailable without searching when Elasticsearch is not enabled', async () => {
    const searchService = buildSearchService(false);

    const result = await searchPages({ user, searchService }, defaultInput);

    expect(result).toEqual({ kind: 'search_unavailable' });
    expect(searchService.searchKeyword).not.toHaveBeenCalled();
  });

  it('returns ok with empty hits when nothing matches', async () => {
    const searchService = buildSearchService();

    const result = await searchPages({ user, searchService }, defaultInput);

    expect(result).toEqual({ kind: 'ok', hits: [], totalCount: 0 });
  });

  it('projects hits to pageId / pagePath / snippet without leaking the body, and takes totalCount from the formatted meta', async () => {
    const searchService = buildSearchService();
    const withBody = mock<IPageHasId>({
      _id: 'abc',
      path: '/p1',
      revision: { body: 'HIDDEN_BODY' },
    });
    const withoutSnippet = mock<IPageHasId>({ _id: 'def', path: '/p2' });
    searchService.formatSearchResult.mockResolvedValue({
      data: [
        {
          data: withBody,
          meta: {
            elasticSearchResult: { snippet: 'snip', highlightedPath: null },
          },
        },
        {
          data: withoutSnippet,
          meta: {
            elasticSearchResult: { snippet: '', highlightedPath: null },
          },
        },
      ],
      meta: { total: 42, hitsCount: 2 },
    });

    const result = await searchPages({ user, searchService }, defaultInput);

    expect(result).toEqual({
      kind: 'ok',
      hits: [
        { pageId: 'abc', pagePath: '/p1', snippet: 'snip' },
        { pageId: 'def', pagePath: '/p2' },
      ],
      totalCount: 42,
    });
    expect(JSON.stringify(result)).not.toContain('HIDDEN_BODY');
  });

  it('drops hits whose path is not a string', async () => {
    const searchService = buildSearchService();
    const raw = mock<IPageHasId>({ _id: 'x', path: undefined });
    searchService.formatSearchResult.mockResolvedValue({
      data: [{ data: raw, meta: {} }],
      meta: { total: 1, hitsCount: 1 },
    });

    const result = await searchPages({ user, searchService }, defaultInput);

    expect(result).toMatchObject({ kind: 'ok', hits: [] });
  });

  it('resolves user groups from both relation models and forwards them with the user, query and sort options', async () => {
    mocks.userGroupRelationFindAllMock.mockResolvedValue(['g1']);
    mocks.externalUserGroupRelationFindAllMock.mockResolvedValue(['e1']);
    const searchService = buildSearchService();
    const input = searchPagesInputSchema.parse({
      query: 'prefix:/docs "a b"',
      limit: 3,
      sort: SORT_AXIS.UPDATED_AT,
      order: SORT_ORDER.ASC,
    });

    await searchPages({ user, searchService }, input);

    expect(searchService.searchKeyword).toHaveBeenCalledWith(
      'prefix:/docs "a b"',
      null,
      user,
      ['g1', 'e1'],
      { limit: 3, sort: SORT_AXIS.UPDATED_AT, order: SORT_ORDER.ASC },
    );
    expect(searchService.formatSearchResult).toHaveBeenCalledWith(
      expect.anything(),
      SearchDelegatorName.DEFAULT,
      user,
      ['g1', 'e1'],
    );
  });

  it('converts a thrown search error into a failed value instead of throwing', async () => {
    const searchService = buildSearchService();
    const cause = new Error('boom');
    searchService.searchKeyword.mockRejectedValue(cause);

    const result = await searchPages({ user, searchService }, defaultInput);

    expect(result).toEqual({ kind: 'failed', cause });
  });

  it('converts a user-group lookup error into a failed value instead of throwing', async () => {
    const cause = new Error('group-boom');
    mocks.userGroupRelationFindAllMock.mockRejectedValue(cause);

    const result = await searchPages(
      { user, searchService: buildSearchService() },
      defaultInput,
    );

    expect(result).toEqual({ kind: 'failed', cause });
  });

  describe('searchPagesInputSchema', () => {
    it('applies defaults and rejects an empty query or an over-limit value', () => {
      expect(searchPagesInputSchema.parse({ query: 'q' })).toEqual({
        query: 'q',
        limit: 10,
        sort: SORT_AXIS.RELATION_SCORE,
        order: SORT_ORDER.DESC,
      });
      expect(searchPagesInputSchema.safeParse({ query: '' }).success).toBe(
        false,
      );
      expect(
        searchPagesInputSchema.safeParse({ query: 'q', limit: 21 }).success,
      ).toBe(false);
    });
  });
});
