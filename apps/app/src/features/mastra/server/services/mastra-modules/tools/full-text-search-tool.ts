import type { RequestContext } from '@mastra/core/request-context';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import {
  searchPages,
  searchPagesInputSchema,
} from '~/features/shared-ai-tools/server';
import loggerFactory from '~/utils/logger';

import type { MastraRequestContextShape } from '../types/request-context';

const logger = loggerFactory('growi:tools:full-text-search-tool');

// Typed view of RequestContext bound to the shared shape so that
// ctx.get('user') / ctx.get('searchService') are statically inferred.
type TypedRequestContext = RequestContext<MastraRequestContextShape>;

const outputSchema = z.discriminatedUnion('result', [
  z.object({
    result: z.literal('ok'),
    hits: z.array(
      z.object({
        pageId: z.string(),
        pagePath: z.string(),
        snippet: z.string().optional(),
      }),
    ),
    totalCount: z.number().int().nonnegative(),
  }),
  z.object({
    result: z.enum(['error', 'context_error']),
    reason: z.string(),
  }),
]);

// Inferred output type, re-used on the client to type the chat message's tool
// parts (see interfaces/chat-tools.ts). Type-only export — erased on import.
export type FullTextSearchToolOutput = z.infer<typeof outputSchema>;

export const fullTextSearchTool = createTool({
  id: 'full-text-search-tool',
  description:
    'Full-text search across the GROWI wiki. Returns viewer-permitted candidate pages (pageId, pagePath, optional snippet) for the calling user via the existing grant-aware search path. Does not return page body; use get-page-content-tool to fetch the body for promising hits.',
  inputSchema: searchPagesInputSchema,
  outputSchema,

  execute: async (inputData, context) => {
    const ctx = context.requestContext as TypedRequestContext;
    const user = ctx.get('user');
    const searchService = ctx.get('searchService');

    // Defensive context guard. Under normal flow the post-message handler
    // populates both keys, but the Mastra runtime resolves them dynamically
    // so we must still type-guard at the tool boundary.
    if (user == null || searchService == null) {
      logger.warn(
        'full-text-search-tool: missing user or searchService in requestContext',
      );
      return {
        result: 'context_error' as const,
        reason: 'user or searchService missing in requestContext',
      };
    }

    const result = await searchPages({ user, searchService }, inputData);

    switch (result.kind) {
      case 'ok':
        return {
          result: 'ok' as const,
          hits: [...result.hits],
          totalCount: result.totalCount,
        };
      case 'search_unavailable':
        return {
          result: 'error' as const,
          reason: 'elasticsearch_not_configured',
        };
      case 'failed':
        return {
          result: 'error' as const,
          reason:
            result.cause instanceof Error && result.cause.message.length > 0
              ? result.cause.message
              : 'search_failed',
        };
    }
  },
});
