import type { IUserHasId } from '@growi/core';
import type { AuthInfo } from '@modelcontextprotocol/server';

// Values are unknown: readers must validate with a type guard before use.
export type McpAuthExtra = Readonly<Record<string, unknown>>;

export type McpCallerContext = {
  readonly user: IUserHasId;
  readonly ip: string | undefined;
  readonly endpoint: string;
  readonly extra?: McpAuthExtra;
};

const CALLER_KEY = 'caller';

// The SDK passes authInfo through unverified and downstream never uses the
// token, so a constant keeps the real token out of logs and activity records.
const FIXED_TOKEN = 'growi-mcp-caller-context';
const FIXED_CLIENT_ID = 'growi-mcp';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value != null && !Array.isArray(value);

const isUser = (value: unknown): value is IUserHasId =>
  isRecord(value) && value._id != null;

const isCallerContext = (value: unknown): value is McpCallerContext =>
  isRecord(value) &&
  isUser(value.user) &&
  (value.ip === undefined || typeof value.ip === 'string') &&
  typeof value.endpoint === 'string' &&
  (value.extra === undefined || isRecord(value.extra));

export const toAuthInfo = (caller: McpCallerContext): AuthInfo => ({
  token: FIXED_TOKEN,
  clientId: FIXED_CLIENT_ID,
  scopes: [],
  extra: { [CALLER_KEY]: caller },
});

export const readCallerContext = (
  authInfo: AuthInfo | undefined,
): McpCallerContext | null => {
  const candidate = authInfo?.extra?.[CALLER_KEY];
  return isCallerContext(candidate) ? candidate : null;
};
