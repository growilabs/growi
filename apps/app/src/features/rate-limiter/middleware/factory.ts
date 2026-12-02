import type { IUserHasId } from '@growi/core';
import { ErrorV3 } from '@growi/core/dist/models';
import type { Handler, Request, Response } from 'express';

import { rateLimitErrorCode } from '~/interfaces/errors/rate-limit';
import loggerFactory from '~/utils/logger';

import {
  consumeIpPoints,
  consumeUserPoints,
  type RateLimitTarget,
} from './consume-endpoint-points';
import { normalizeEndpointPath } from './endpoint-config';

const logger = loggerFactory('growi:middleware:api-rate-limit');

const APIV3_PATH_PREFIX = '/_api/v3/';

// apiv3 clients read the error code from the `errors` envelope; other routes
// keep the plain status response.
const respondTooManyRequests = (endpoint: string, res: Response): void => {
  if (endpoint.startsWith(APIV3_PATH_PREFIX)) {
    res.status(429).json({
      errors: [
        new ErrorV3('Too many requests', rateLimitErrorCode.TOO_MANY_REQUESTS),
      ],
    });
    return;
  }
  res.sendStatus(429);
};

export const middlewareFactory = (): Handler => {
  return async (req: Request & { user?: IUserHasId }, res, next) => {
    const endpoint = normalizeEndpointPath(req.path);
    const target: RateLimitTarget = { endpoint: req.path, method: req.method };

    // check for the current user
    if (req.user != null) {
      try {
        await consumeUserPoints(req.user._id, target);
      } catch {
        logger.error(`${req.user._id}: too many request at ${endpoint}`);
        return respondTooManyRequests(endpoint, res);
      }
    }

    // check for ip
    try {
      await consumeIpPoints(req.ip ?? '', target);
    } catch {
      logger.error(`${req.ip}: too many request at ${endpoint}`);
      return respondTooManyRequests(endpoint, res);
    }

    return next();
  };
};
