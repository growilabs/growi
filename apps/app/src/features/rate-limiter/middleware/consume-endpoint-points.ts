import md5 from 'md5';

import { DEFAULT_USERS_PER_IP_PROSPECTION } from '../config';
import { consumePoints, resolveMaxRequests } from './consume-points';
import {
  normalizeEndpointPath,
  resolveEndpointConfig,
} from './endpoint-config';
import { rateLimiterFactory } from './rate-limiter-factory';

export type RateLimitTarget = {
  // The request path as received: normalization happens here, once.
  readonly endpoint: string;
  readonly method: string;
};

export type EndpointLimiter = {
  // The normalized endpoint the points are counted against.
  readonly endpoint: string;
  /**
   * Counts against the endpoint's per-user limit (`maxRequests`).
   * Rejects when the limit is exceeded.
   */
  readonly consumeUserPoints: (userId: string) => Promise<void>;
  /**
   * Counts against the endpoint's per-IP limit
   * (`maxRequests` x `usersPerIpProspection`). Rejects when the limit is exceeded.
   */
  readonly consumeIpPoints: (ip: string) => Promise<void>;
  /**
   * Whether the IP has used up its per-IP limit, without counting this call.
   */
  readonly isIpLimitReached: (ip: string) => Promise<boolean>;
};

/**
 * Resolves the endpoint's bucket and limits once, for the per-user and the
 * per-IP count of one request.
 */
export const createEndpointLimiter = (
  target: RateLimitTarget,
): EndpointLimiter => {
  const endpoint = normalizeEndpointPath(target.endpoint);
  const config = resolveEndpointConfig(endpoint);
  const keyOf = (subject: string): string =>
    md5(`${subject}_${endpoint}_${target.method}`);
  const ipMultiplier =
    config?.usersPerIpProspection ?? DEFAULT_USERS_PER_IP_PROSPECTION;

  return {
    endpoint,
    consumeUserPoints: async (userId) => {
      await consumePoints(target.method, keyOf(userId), config);
    },
    consumeIpPoints: async (ip) => {
      await consumePoints(target.method, keyOf(ip), config, ipMultiplier);
    },
    isIpLimitReached: async (ip) => {
      const key = keyOf(ip);
      const maxRequests = resolveMaxRequests(
        target.method,
        config,
        ipMultiplier,
      );
      const res = await rateLimiterFactory
        .getOrCreateRateLimiter(key, maxRequests)
        .get(key);
      return res != null && res.consumedPoints >= maxRequests;
    },
  };
};
