import { z } from 'zod';

import {
  type SearchPagesInput,
  searchPageHitSchema,
  searchPages,
  searchPagesInputSchema,
} from '~/features/shared-ai-tools/server';
import { SupportedAction } from '~/interfaces/activity';

import type { McpToolDeclaration } from './types';
import { UNTRUSTED_CONTENT_NOTICE } from './untrusted-content-notice';

const SEARCH_UNAVAILABLE_MESSAGE =
  'Full-text search is not available on this GROWI instance.';
const SEARCH_FAILED_MESSAGE =
  'The search could not be completed. Try again later.';

// A discriminated union of objects: the SDK recognises it as an object root,
// so structuredContent is not wrapped.
const searchPagesMcpOutputSchema = z.discriminatedUnion('result', [
  z.object({
    result: z.literal('ok'),
    hits: z.array(searchPageHitSchema).readonly(),
    totalCount: z.number(),
  }),
  z.object({
    result: z.literal('search_unavailable'),
    message: z.string(),
  }),
  z.object({
    result: z.literal('search_failed'),
    message: z.string(),
  }),
]);

type SearchPagesMcpOutput = z.infer<typeof searchPagesMcpOutputSchema>;

const searchFailedOutput: SearchPagesMcpOutput = {
  result: 'search_failed',
  message: SEARCH_FAILED_MESSAGE,
};

export const searchPagesMcpTool: McpToolDeclaration<
  SearchPagesInput,
  SearchPagesMcpOutput
> = {
  name: 'search_pages',
  title: 'Search GROWI pages',
  description: [
    "Full-text search over the GROWI wiki. Returns the same pages the access token owner gets from GROWI's own search screen.",
    'Returns up to `limit` hits, each with pageId, pagePath and an optional snippet, plus the total number of matching pages.',
    'Snippets are only excerpts: call `get_page_content` with a hit pageId or pagePath to read the page body.',
    'Depending on the wiki settings, hits can include restricted pages that the token owner cannot view. Such a hit never has a snippet, and `get_page_content` answers "not_found_or_forbidden" for it.',
    'The result is "search_unavailable" when full-text search is not configured on the instance, and "search_failed" on a temporary failure.',
    UNTRUSTED_CONTENT_NOTICE,
  ].join('\n'),
  action: SupportedAction.ACTION_MCP_TOOL_SEARCH_PAGES,
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: searchPagesInputSchema,
  outputSchema: searchPagesMcpOutputSchema,
  errorResults: ['search_unavailable', 'search_failed'],
  run: async (caller, input, deps) => {
    const result = await searchPages(
      { user: caller.user, searchService: deps.searchService },
      input,
    );

    switch (result.kind) {
      case 'ok':
        return {
          result: 'ok',
          hits: result.hits,
          totalCount: result.totalCount,
        };
      case 'search_unavailable':
        return {
          result: 'search_unavailable',
          message: SEARCH_UNAVAILABLE_MESSAGE,
        };
      case 'failed':
        return searchFailedOutput;
    }
  },
  fallbackOutput: searchFailedOutput,
};
