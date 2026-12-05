import type { RequestContext } from '@mastra/core/request-context';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

// Sub-barrel, not the feature barrel: the feature barrel also loads the real
// user-group model (via search-pages), which breaks this tool's spec that
// replaces mongoose wholesale.
import {
  readPageContent,
  readPageContentInputSchema,
} from '~/features/shared-ai-tools/server/read-page-content';
import loggerFactory from '~/utils/logger';

import type { MastraRequestContextShape } from '../types/request-context';

const logger = loggerFactory('growi:tools:get-page-content-tool');

// Typed view of RequestContext bound to the shared shape so that
// ctx.get('user') is statically inferred.
type TypedRequestContext = RequestContext<MastraRequestContextShape>;

const outputSchema = z.discriminatedUnion('result', [
  z.object({
    result: z.literal('ok'),
    page: z.object({
      // Stable page id, surfaced so the client can build an in-app permalink
      // (/{pageId}) for the "sources" UI instead of relying on the model to
      // emit a (frequently wrong-origin) URL.
      pageId: z.string(),
      path: z.string(),
      // Optional: legacy pages predating the timestamps schema can have
      // `updatedAt == null` (the rest of the codebase guards this — see
      // file-uploader-switch.ts / slack-integration.ts / customize.ts).
      updatedAt: z.string().optional(),
      totalLines: z.number().int().nonnegative(),
      // Content fields are present only in "content mode" (offset provided, or
      // the small-page optimization on the first call). In "outline mode"
      // (offset omitted on a long page) they are omitted and `outline` carries
      // the heading list instead.
      content: z.string().optional(),
      offset: z.number().int().positive().optional(),
      limit: z.number().int().positive().optional(),
      hasMore: z.boolean().optional(),
      // Outline is present only on the first call (offset omitted).
      outline: z
        .array(
          z.object({
            line: z.number().int().positive(),
            level: z.number().int().min(1).max(6),
            heading: z.string(),
          }),
        )
        .optional(),
    }),
  }),
  z.object({
    result: z.enum([
      'not_found_or_forbidden',
      'missing_input',
      'context_error',
    ]),
    reason: z.string(),
  }),
]);

// Inferred output type, re-used on the client to type the chat message's tool
// parts (see interfaces/chat-tools.ts). Exported as a type only — `import type`
// erases it, so this never pulls server runtime code into the client bundle.
export type GetPageContentToolOutput = z.infer<typeof outputSchema>;

export const getPageContentTool = createTool({
  id: 'get-page-content-tool',
  description:
    "Fetch the Markdown body of a wiki page by pageId or pagePath, respecting viewer permissions. On the first call (offset omitted) returns the page outline plus the first `limit` lines; re-call with `offset` set to an outline entry's `line` to drill into a section. Returns a structured failure on missing input, missing context, or denied / missing page. Use this after full-text-search-tool to read the body of a promising hit.",
  inputSchema: readPageContentInputSchema,
  outputSchema,

  execute: async (inputData, context) => {
    const ctx = context.requestContext as TypedRequestContext;
    const user = ctx.get('user');

    // Defensive context guard. The post-message handler populates this key
    // under normal flow, but the Mastra runtime resolves it dynamically so
    // we still type-guard at the tool boundary.
    if (user == null) {
      logger.warn('get-page-content-tool: missing user in requestContext');
      return {
        result: 'context_error' as const,
        reason: 'user missing in requestContext',
      };
    }

    const result = await readPageContent({ user }, inputData);

    switch (result.kind) {
      case 'ok':
        return { result: 'ok' as const, page: result.page };
      case 'not_found_or_forbidden':
        return {
          result: 'not_found_or_forbidden' as const,
          reason: 'page not found or viewer is not permitted',
        };
      case 'missing_input':
        return {
          result: 'missing_input' as const,
          reason: 'pageId or pagePath required',
        };
      case 'failed':
        return {
          result: 'not_found_or_forbidden' as const,
          reason:
            result.cause instanceof Error && result.cause.message.length > 0
              ? result.cause.message
              : 'fetch_failed',
        };
    }
  },
});
