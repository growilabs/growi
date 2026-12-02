import type { IApiRateLimitConfig } from '../config';
import { generateApiRateLimitConfig } from '../utils/config-generator';

export const normalizeEndpointPath = (path: string): string => {
  let decodedPath = path;
  try {
    decodedPath = decodeURI(path);
  } catch {
    // Keep malformed paths distinct; routing may reject them later.
  }

  const normalizedPath = decodedPath.toLowerCase().replace(/\/{2,}/g, '/');
  return normalizedPath.length > 1
    ? normalizedPath.replace(/\/+$/, '')
    : normalizedPath;
};

// config sample
// API_RATE_LIMIT_010_FOO_ENDPOINT=/_api/v3/foo
// API_RATE_LIMIT_010_FOO_METHODS=GET,POST
// API_RATE_LIMIT_010_FOO_MAX_REQUESTS=10

// generate ApiRateLimitConfig for api rate limiter
const apiRateLimitConfig = generateApiRateLimitConfig();
const configWithoutRegExp = Object.fromEntries(
  Object.entries(apiRateLimitConfig.withoutRegExp).map(([path, config]) => [
    normalizeEndpointPath(path),
    config,
  ]),
);
const configWithRegExp = apiRateLimitConfig.withRegExp;
const allRegExp = new RegExp(Object.keys(configWithRegExp).join('|'), 'i');
const keysWithRegExp = Object.keys(configWithRegExp).map(
  (key) => new RegExp(`^${key}`, 'i'),
);
const valuesWithRegExp = Object.values(configWithRegExp);

/**
 * @param endpoint an endpoint already passed through normalizeEndpointPath
 */
export const resolveEndpointConfig = (
  endpoint: string,
): IApiRateLimitConfig | undefined => {
  const configForEndpoint = configWithoutRegExp[endpoint];
  if (configForEndpoint != null) {
    return configForEndpoint;
  }
  if (!allRegExp.test(endpoint)) {
    return undefined;
  }
  // The last matching pattern wins.
  const index = keysWithRegExp.findLastIndex((key) => key.test(endpoint));
  return index === -1 ? undefined : valuesWithRegExp[index];
};
