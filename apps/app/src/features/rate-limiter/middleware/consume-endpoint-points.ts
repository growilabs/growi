import md5 from 'md5';
import { RateLimiterRes } from 'rate-limiter-flexible';

import { DEFAULT_USERS_PER_IP_PROSPECTION } from '../config';
import { consumePoints } from './consume-points';
import {
  normalizeEndpointPath,
  resolveEndpointConfig,
} from './endpoint-config';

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
};

/**
 * How long to wait before the next request is accepted, from what
 * `consumeUserPoints` / `consumeIpPoints` rejected with. Undefined when the
 * rejection is not an exceeded limit (the count could not be stored).
 */
export const getRetryAfterSeconds = (rejection: unknown): number | undefined =>
  rejection instanceof RateLimiterRes
    ? Math.max(1, Math.ceil(rejection.msBeforeNext / 1000))
    : undefined;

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
  };
};
