export const MCP_ENDPOINT_PATH = '/_api/v3/mcp';

export type McpSettingsResponse = { readonly mcpEnabled: boolean };
export type McpSettingsUpdateRequest = { readonly mcpEnabled: boolean };
