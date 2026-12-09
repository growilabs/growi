import type { RateLimiterRes } from 'rate-limiter-flexible';

import { DEFAULT_MAX_REQUESTS, type IApiRateLimitConfig } from '../config';
import { rateLimiterFactory } from './rate-limiter-factory';

export const resolveMaxRequests = (
  method: string,
  customizedConfig?: IApiRateLimitConfig,
  maxRequestsMultiplier?: number,
): number => {
  let maxRequests = DEFAULT_MAX_REQUESTS;

  // use customizedConfig. 'ALL' is never a request method: a caller passes it
  // to count every method in one bucket, so the configured method list does
  // not apply.
  if (
    customizedConfig != null &&
    (method === 'ALL' ||
      customizedConfig.method.includes(method) ||
      customizedConfig.method === 'ALL')
  ) {
    maxRequests = customizedConfig.maxRequests;
  }

  // multiply
  if (maxRequestsMultiplier != null) {
    maxRequests *= maxRequestsMultiplier;
  }

  return maxRequests;
};

export const consumePoints = async (
  method: string,
  key: string | null,
  customizedConfig?: IApiRateLimitConfig,
  maxRequestsMultiplier?: number,
): Promise<RateLimiterRes | undefined> => {
  if (key == null) {
    return;
  }

  const maxRequests = resolveMaxRequests(
    method,
    customizedConfig,
    maxRequestsMultiplier,
  );

  const rateLimiter = rateLimiterFactory.getOrCreateRateLimiter(
    key,
    maxRequests,
  );

  const pointsToConsume = 1;
  const rateLimiterRes = await rateLimiter.consume(key, pointsToConsume);
  return rateLimiterRes;
};
