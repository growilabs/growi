// PROVISIONAL(remote-mcp-server-oauth): delete this file, together with its
// test, when the OAuth implementation of McpAuth replaces it. It must not ship
// in a release.
import { respondJsonRpcError } from '../json-rpc-error-response';
import type { McpAuthFailureResponder } from './types';

// One challenge-less 401 for every reason, so the response never
// tells which way a token was rejected.
export const respondAuthFailure: McpAuthFailureResponder = (_req, res) => {
  respondJsonRpcError(res, 'unauthorized');
};
