import { authenticateByAccessToken } from './access-token-authenticator';
import { respondAuthFailure } from './auth-failure-response';
import type { McpAuth } from './types';

export type { McpAuth, McpAuthFailureReason, McpAuthResult } from './types';

// PROVISIONAL(remote-mcp-server-oauth): replace both functions with the OAuth
// implementations. This object is the only place the router takes them from.
export const mcpAuth: McpAuth = {
  authenticate: authenticateByAccessToken,
  respondAuthFailure,
};
