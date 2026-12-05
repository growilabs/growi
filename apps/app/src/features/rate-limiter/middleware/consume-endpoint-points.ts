import md5 from 'md5';

import { DEFAULT_USERS_PER_IP_PROSPECTION } from '../config';
import { consumePoints } from './consume-points';
import {
  normalizeEndpointPath,
  resolveEndpointConfig,
} from './endpoint-config';

export type RateLimitTarget = {
  readonly endpoint: string;
  readonly method: string;
};

const resolveBucket = (subject: string, target: RateLimitTarget) => {
  const endpoint = normalizeEndpointPath(target.endpoint);
  return {
    key: md5(`${subject}_${endpoint}_${target.method}`),
    config: resolveEndpointConfig(endpoint),
  };
};

/**
 * Counts against the endpoint's per-user limit (`maxRequests`).
 * Rejects when the limit is exceeded.
 */
export const consumeUserPoints = async (
  userId: string,
  target: RateLimitTarget,
): Promise<void> => {
  const { key, config } = resolveBucket(userId, target);
  await consumePoints(target.method, key, config);
};

/**
 * Counts against the endpoint's per-IP limit
 * (`maxRequests` x `usersPerIpProspection`). Rejects when the limit is exceeded.
 */
export const consumeIpPoints = async (
  ip: string,
  target: RateLimitTarget,
): Promise<void> => {
  const { key, config } = resolveBucket(ip, target);
  await consumePoints(
    target.method,
    key,
    config,
    config?.usersPerIpProspection ?? DEFAULT_USERS_PER_IP_PROSPECTION,
  );
};
