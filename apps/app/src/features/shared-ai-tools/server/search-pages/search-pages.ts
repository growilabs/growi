import type { IUserHasId } from '@growi/core';
import { z } from 'zod';

import ExternalUserGroupRelation from '~/features/external-user-group/server/models/external-user-group-relation';
import { SORT_AXIS, SORT_ORDER } from '~/interfaces/search';
import UserGroupRelation from '~/server/models/user-group-relation';
import type SearchService from '~/server/service/search';
import loggerFactory from '~/utils/logger';

const logger = loggerFactory('growi:features:shared-ai-tools:search-pages');

const MAX_QUERY_CHARS = 500;

export const searchPagesInputSchema = z.object({
  query: z
    .string()
    .min(1)
    .max(MAX_QUERY_CHARS)
    .describe(
      [
        'Search query for the GROWI wiki full-text index.',
        'Write in the user input language; tokens may be combined with the following operators (all optional):',
        '  - "word"            : phrase match (e.g. "release notes")',
        '  - -word / -"phrase" : exclude term / phrase',
        '  - prefix:/path      : restrict to a page-path subtree (e.g. prefix:/docs/install)',
        '  - -prefix:/path     : exclude a subtree',
        '  - tag:foo           : restrict to pages tagged foo',
        '  - -tag:foo          : exclude pages tagged foo',
        'Operators are AND-combined. Use them only when the user intent clearly maps to a subtree, tag, or exclusion; otherwise prefer plain natural language tokens.',
      ].join('\n'),
    ),
  limit: z
    .number()
    .int()
    .positive()
    .max(20)
    .optional()
    .default(10)
    .describe('Maximum number of hits to return'),
  sort: z
    .enum([
      SORT_AXIS.RELATION_SCORE,
      SORT_AXIS.CREATED_AT,
      SORT_AXIS.UPDATED_AT,
    ])
    .optional()
    .default(SORT_AXIS.RELATION_SCORE)
    .describe(
      [
        'Sort axis for the hits. Default is relevance (relationScore).',
        'Use createdAt / updatedAt only when the user explicitly asks for newest or oldest pages',
        '(e.g. "recently updated docs", "oldest meeting notes"); otherwise leave at the default so',
        'relevance ranking is preserved.',
      ].join(' '),
    ),
  order: z
    .enum([SORT_ORDER.DESC, SORT_ORDER.ASC])
    .optional()
    .default(SORT_ORDER.DESC)
    .describe(
      'Sort direction. `desc` returns the highest values first (newest / most relevant); `asc` returns the lowest values first (oldest).',
    ),
});

export type SearchPagesInput = z.infer<typeof searchPagesInputSchema>;

// The single definition of a search hit: the tools that publish an output
// schema embed this one.
export const searchPageHitSchema = z.object({
  pageId: z.string(),
  pagePath: z.string(),
  snippet: z.string().optional(),
});

export type SearchPageHit = z.infer<typeof searchPageHitSchema>;

export type SearchPagesResult =
  | {
      readonly kind: 'ok';
      readonly hits: readonly SearchPageHit[];
      readonly totalCount: number;
    }
  | { readonly kind: 'search_unavailable' }
  | { readonly kind: 'failed'; readonly cause: unknown };

export const searchPages = async (
  deps: { readonly user: IUserHasId; readonly searchService: SearchService },
  input: SearchPagesInput,
): Promise<SearchPagesResult> => {
  const { user, searchService } = deps;
  const { query, limit, sort, order } = input;

  // Early return when Elasticsearch is not configured (OSS deployments
  // without ES URI).
  if (searchService.isElasticsearchEnabled === false) {
    logger.debug('elasticsearch is not configured');
    return { kind: 'search_unavailable' };
  }

  try {
    // Resolve user-group ids the same way as the existing /_search route
    // (server/routes/search.ts): SearchService does NOT resolve
    // them internally, so GRANT_USER_GROUP pages would be hidden from
    // members otherwise.
    const userGroups = [
      ...(await UserGroupRelation.findAllUserGroupIdsRelatedToUser(user)),
      ...(await ExternalUserGroupRelation.findAllUserGroupIdsRelatedToUser(
        user,
      )),
    ];

    // Pass query through unchanged: SearchService.parseQueryString interprets
    // operators (prefix:, tag:, "phrase", -word, ...). Do NOT sanitize or
    // rewrite the query string here — that would duplicate the parser.
    // sort / order are forwarded verbatim — SearchService /
    // ElasticsearchDelegator already maps SORT_AXIS values to ES field names
    // (relationScore -> _score, createdAt -> created_at, updatedAt ->
    // updated_at) via ES_SORT_AXIS, so no translation happens here.
    const [searchResult, delegatorName] = await searchService.searchKeyword(
      query,
      null,
      user,
      userGroups,
      { limit, sort, order },
    );

    // Route the raw ES result through the same formatter the /_api/search
    // route uses (server/routes/search.ts). formatSearchResult applies the
    // canShowSnippet() visibility gate and the body / body.ja / body.en /
    // comments highlight fallback, so the snippet matches the standard
    // search path exactly.
    const formatted = await searchService.formatSearchResult(
      searchResult,
      delegatorName,
      user,
      userGroups,
    );

    // Project to the minimal shape. Never return `item.data` wholesale: it is
    // the full page document. Body retrieval belongs to readPageContent.
    const hits: SearchPageHit[] = formatted.data.flatMap((item) => {
      // With nqName: null this always resolves the DEFAULT delegator, so
      // formatSearchResult takes its formattable path and `item.data` is a
      // resolved page document. On the non-formattable path `item.data` would
      // be the raw delegator hit, whose `path` is undefined — drop such hits
      // defensively.
      if (typeof item.data.path !== 'string') {
        return [];
      }
      const snippet = item.meta?.elasticSearchResult?.snippet;
      return [
        {
          pageId: String(item.data._id),
          pagePath: item.data.path,
          ...(typeof snippet === 'string' && snippet.length > 0
            ? { snippet }
            : {}),
        },
      ];
    });

    return { kind: 'ok', hits, totalCount: formatted.meta.total };
  } catch (cause) {
    logger.error('search-pages failed', cause);
    return { kind: 'failed', cause };
  }
};
