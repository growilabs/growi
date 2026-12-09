import { z } from 'zod';

import {
  pageContentSchema,
  type ReadPageContentInput,
  readPageContent,
  readPageContentInputSchema,
} from '~/features/shared-ai-tools/server';
import { SupportedAction } from '~/interfaces/activity';

import type { McpToolDeclaration } from './types';
import { UNTRUSTED_CONTENT_NOTICE } from './untrusted-content-notice';

const NOT_FOUND_OR_FORBIDDEN_MESSAGE =
  'The page was not found, or you are not permitted to view it.';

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
]);

type GetPageContentMcpOutput = z.infer<typeof getPageContentMcpOutputSchema>;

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
    UNTRUSTED_CONTENT_NOTICE,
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
      // missing_input cannot occur here: the SDK validates the arguments
      // against inputSchema before run() and answers an input error itself.
      case 'missing_input':
      case 'failed':
        // Same output as not_found_or_forbidden so that an error cannot be
        // used to tell whether a page exists.
        return notFoundOrForbiddenOutput;
    }
  },
  fallbackOutput: notFoundOrForbiddenOutput,
};
