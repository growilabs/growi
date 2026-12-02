import { getPageContentMcpTool } from './get-page-content-tool';
import { searchPagesMcpTool } from './search-pages-tool';
import type { AnyMcpToolDeclaration } from './types';

export type {
  AnyMcpToolDeclaration,
  McpToolDeclaration,
  McpToolDeps,
} from './types';

export const MCP_TOOL_DECLARATIONS: readonly AnyMcpToolDeclaration[] = [
  searchPagesMcpTool,
  getPageContentMcpTool,
];
