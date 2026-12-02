import { authenticateByAccessToken } from './access-token-authenticator';
import { respondAuthFailure } from './auth-failure-response';
import type { McpAuth } from './types';

export type { McpAuth, McpAuthFailureReason, McpAuthResult } from './types';

export const mcpAuth: McpAuth = {
  authenticate: authenticateByAccessToken,
  respondAuthFailure,
};
