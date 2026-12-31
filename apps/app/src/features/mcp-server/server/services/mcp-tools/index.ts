import { getPageContentMcpTool } from './get-page-content-tool';
import { searchPagesMcpTool } from './search-pages-tool';
import type { AnyMcpToolDeclaration } from './types';

export type {
  AnyMcpToolDeclaration,
  McpToolDeclaration,
  McpToolDeps,
} from './types';
export { UNTRUSTED_CONTENT_NOTICE } from './untrusted-content-notice';

export const MCP_TOOL_DECLARATIONS: readonly AnyMcpToolDeclaration[] = [
  searchPagesMcpTool,
  getPageContentMcpTool,
];
