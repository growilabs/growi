import { McpServer, type McpServerFactory } from '@modelcontextprotocol/server';

import type ActivityService from '~/server/service/activity';
import type SearchService from '~/server/service/search';

import { readCallerContext } from './caller-context';
import { MCP_TOOL_DECLARATIONS, UNTRUSTED_CONTENT_NOTICE } from './mcp-tools';
import { registerMcpTools } from './register-mcp-tools';

type GrowiMcpServerDeps = {
  readonly searchService: SearchService;
  readonly activityService: Pick<ActivityService, 'createActivity'>;
  readonly version: string;
};

const INSTRUCTIONS = [
  'Use search_pages to find GROWI wiki pages by keyword, then use get_page_content to read the body of a page from its pageId or pagePath.',
  UNTRUSTED_CONTENT_NOTICE,
].join('\n');

export const createGrowiMcpServerFactory =
  ({
    searchService,
    activityService,
    version,
  }: GrowiMcpServerDeps): McpServerFactory =>
  (ctx) => {
    const caller = readCallerContext(ctx.authInfo);
    if (caller == null) {
      // The router always attaches a caller, so this is a defect (for
      // example, an SDK update that carries authInfo differently). Throwing
      // makes the SDK answer its fixed 500 and report the error.
      throw new Error('The MCP request carries no caller context');
    }
    const server = new McpServer(
      { name: 'GROWI', version },
      {
        instructions: INSTRUCTIONS,
        // The tool list never changes (see research.md's listChanged Decision).
        capabilities: { tools: { listChanged: false } },
      },
    );

    registerMcpTools(server, MCP_TOOL_DECLARATIONS, caller, {
      searchService,
      recordActivity: async ({ user, ip, endpoint }, action) => {
        await activityService.createActivity({
          ip,
          endpoint,
          action,
          user: user._id,
          snapshot: { username: user.username },
        });
      },
    });

    return server;
  };
