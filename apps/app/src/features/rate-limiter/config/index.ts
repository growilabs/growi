import { MCP_ENDPOINT_PATH } from '~/features/mcp-server/interfaces/mcp-settings';

export type IApiRateLimitConfig = {
  method: string;
  maxRequests: number;
  usersPerIpProspection?: number;
};
export type IApiRateLimitEndpointMap = {
  [endpoint: string]: IApiRateLimitConfig;
};

export const DEFAULT_MAX_REQUESTS = 500;
export const DEFAULT_DURATION_SEC = 60;
export const DEFAULT_USERS_PER_IP_PROSPECTION = 5;

const MAX_REQUESTS_TIER_1 = 5;
const MAX_REQUESTS_TIER_2 = 20;
const MAX_REQUESTS_TIER_3 = 50;
const MAX_REQUESTS_TIER_4 = 100;

// default config without reg exp
export const defaultConfig: IApiRateLimitEndpointMap = {
  '/_api/v3/healthcheck': {
    method: 'GET',
    maxRequests: 60,
    usersPerIpProspection: 1,
  },
  '/_api/v3/ai-usage': {
    method: 'GET',
    maxRequests: MAX_REQUESTS_TIER_1,
    usersPerIpProspection: 1,
  },
  '/_api/v3/installer': {
    method: 'POST',
    maxRequests: MAX_REQUESTS_TIER_1,
    usersPerIpProspection: 1,
  },
  '/_api/v3/login': {
    method: 'POST',
    maxRequests: MAX_REQUESTS_TIER_1,
    usersPerIpProspection: 100,
  },
  '/_api/v3/invited': {
    method: 'POST',
    maxRequests: MAX_REQUESTS_TIER_2,
  },
  '/_api/v3/register': {
    method: 'POST',
    maxRequests: MAX_REQUESTS_TIER_1,
    usersPerIpProspection: 20,
  },
  '/_api/v3/user-activation/register': {
    method: 'POST',
    maxRequests: MAX_REQUESTS_TIER_1,
    usersPerIpProspection: 20,
  },
  '/_api/login/testLdap': {
    method: 'POST',
    maxRequests: MAX_REQUESTS_TIER_2,
    usersPerIpProspection: 1,
  },
  '/_api/check_username': {
    method: 'GET',
    maxRequests: MAX_REQUESTS_TIER_3,
  },
  // Username suggestions, called on every keystroke burst in the search page's
  // author/editor fields. Each request walks index entries proportional to the
  // number of non-matching usernames it passes, so the global default of 500/min
  // is far more headroom than a typeahead needs: the input debounces for 400ms
  // and each keyword is fetched once and cached client-side, which puts real
  // sustained typing well inside this tier.
  // Unlike most entries here, every logged-in user hits this one, so the per-IP
  // allowance (maxRequests x usersPerIpProspection) has to assume a shared egress
  // IP: at the default of 5 a corporate NAT would share 500/min across everyone
  // behind it and start returning 429s to legitimate typing. Raised so the
  // per-user limit above stays the one that does the work.
  '/_api/v3/users/usernames': {
    method: 'GET',
    maxRequests: MAX_REQUESTS_TIER_4,
    usersPerIpProspection: 20,
  },
  // The per-IP allowance covers many users sharing one client's egress IP.
  // The path is imported, not written out, so that it cannot drift from the
  // endpoint and silently fall back to the default limit (see the
  // remote-mcp-server-route design.md).
  [MCP_ENDPOINT_PATH]: {
    method: 'ALL',
    maxRequests: 120,
    usersPerIpProspection: 100,
  },
};

const isDev = process.env.NODE_ENV === 'development';
const defaultConfigWithRegExpForDev: IApiRateLimitEndpointMap = isDev
  ? {
      '/__nextjs_original-stack-frame': {
        method: 'GET',
        maxRequests: Infinity,
      },
    }
  : {};

// default config with reg exp
export const defaultConfigWithRegExp: IApiRateLimitEndpointMap = {
  ...defaultConfigWithRegExpForDev,

  '/forgot-password/.*': {
    method: 'ALL',
    maxRequests: MAX_REQUESTS_TIER_1,
  },
  '/_api/v3/forgot-password(?:/.*)?': {
    method: 'ALL',
    maxRequests: MAX_REQUESTS_TIER_1,
  },
  '/user-activation/.*': {
    method: 'GET',
    maxRequests: MAX_REQUESTS_TIER_1,
  },
  '/_api/v3/user-activation/.*': {
    method: 'GET',
    maxRequests: MAX_REQUESTS_TIER_1,
  },
  '/attachment/[0-9a-z]{24}': {
    method: 'GET',
    maxRequests: MAX_REQUESTS_TIER_4,
  },
  '/download/[0-9a-z]{24}': {
    method: 'GET',
    maxRequests: MAX_REQUESTS_TIER_4,
  },
  '/share/[0-9a-z]{24}': {
    method: 'GET',
    maxRequests: MAX_REQUESTS_TIER_4,
  },
  // Each request converts a whole attachment. The bucket is per attachment
  // (the path holds its id).
  '/_api/v3/attachments/[0-9a-f]{24}/reextract': {
    method: 'POST',
    maxRequests: MAX_REQUESTS_TIER_1,
  },
};
