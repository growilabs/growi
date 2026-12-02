import { z } from 'zod';

import {
  type PageContent,
  type ReadPageContentInput,
  readPageContent,
  readPageContentInputSchema,
} from '~/features/mastra/server/services/mastra-modules/tools/shared';
import { SupportedAction } from '~/interfaces/activity';
import loggerFactory from '~/utils/logger';

import type { McpToolDeclaration } from './types';

const logger = loggerFactory('growi:features:mastra:mcp:get-page-content-tool');

const NOT_FOUND_OR_FORBIDDEN_MESSAGE =
  'The page was not found, or you are not permitted to view it.';
const MISSING_INPUT_MESSAGE = 'Either pageId or pagePath must be provided.';

// Mirrors the shared PageContent. The declaration's type below catches a
// removed required field or a changed type, but not a dropped optional field.
const pageContentSchema = z.object({
  pageId: z.string(),
  path: z.string(),
  updatedAt: z.string().optional(),
  totalLines: z.number().int().nonnegative(),
  content: z.string().optional(),
  offset: z.number().int().positive().optional(),
  limit: z.number().int().positive().optional(),
  hasMore: z.boolean().optional(),
  outline: z
    .array(
      z.object({
        line: z.number().int().positive(),
        level: z.union([
          z.literal(1),
          z.literal(2),
          z.literal(3),
          z.literal(4),
          z.literal(5),
          z.literal(6),
        ]),
        heading: z.string(),
      }),
    )
    .optional(),
});

// A discriminated union of objects: the SDK recognises it as an object root,
// so structuredContent is not wrapped.
const getPageContentMcpOutputSchema = z.discriminatedUnion('result', [
  z.object({
    result: z.literal('ok'),
    page: pageContentSchema,
  }),
  z.object({
    result: z.literal('not_found_or_forbidden'),
    message: z.string(),
  }),
  z.object({
    result: z.literal('missing_input'),
    message: z.string(),
  }),
]);

export type GetPageContentMcpOutput =
  | { readonly result: 'ok'; readonly page: PageContent }
  | {
      readonly result: 'not_found_or_forbidden' | 'missing_input';
      readonly message: string;
    };

const notFoundOrForbiddenOutput: GetPageContentMcpOutput = {
  result: 'not_found_or_forbidden',
  message: NOT_FOUND_OR_FORBIDDEN_MESSAGE,
};

export const getPageContentMcpTool: McpToolDeclaration<
  ReadPageContentInput,
  GetPageContentMcpOutput
> = {
  name: 'get_page_content',
  title: 'Get GROWI page content',
  description: [
    'Read the Markdown body of a GROWI wiki page, identified by `pageId` or `pagePath`, if the access token owner is allowed to view it.',
    'Use `search_pages` first to find the pageId or pagePath of a promising page.',
    'When `offset` is omitted, the result holds the heading outline (each entry has a line number) and, if the whole page fits within `limit` lines, the content as well.',
    'To read a section, call again with `offset` set to a heading line number from the outline; the result then holds up to `limit` lines (default 200, max 500) starting there, and `hasMore` tells whether more lines follow.',
    'The result is "not_found_or_forbidden" when the page does not exist, is not viewable, or could not be read; the two cases are deliberately indistinguishable.',
  ].join('\n'),
  action: SupportedAction.ACTION_MCP_TOOL_GET_PAGE_CONTENT,
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: readPageContentInputSchema,
  outputSchema: getPageContentMcpOutputSchema,
  run: async (caller, input) => {
    const result = await readPageContent({ user: caller.user }, input);

    switch (result.kind) {
      case 'ok':
        return { result: 'ok', page: result.page };
      case 'not_found_or_forbidden':
        return notFoundOrForbiddenOutput;
      case 'missing_input':
        return { result: 'missing_input', message: MISSING_INPUT_MESSAGE };
      case 'failed':
        // Same output as not_found_or_forbidden so that an error cannot be
        // used to tell whether a page exists.
        logger.error(result.cause);
        return notFoundOrForbiddenOutput;
    }
  },
  fallbackOutput: notFoundOrForbiddenOutput,
};
