import type { IUserHasId } from '@growi/core';
import { ErrorV3 } from '@growi/core/dist/models';
import type { Handler, Request, Response } from 'express';

import { rateLimitErrorCode } from '~/interfaces/errors/rate-limit';
import loggerFactory from '~/utils/logger';

import { createEndpointLimiter } from './consume-endpoint-points';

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
    const limiter = createEndpointLimiter({
      endpoint: req.path,
      method: req.method,
    });
    const { endpoint } = limiter;

    // check for the current user
    if (req.user != null) {
      try {
        await limiter.consumeUserPoints(req.user._id);
      } catch {
        logger.error(`${req.user._id}: too many request at ${endpoint}`);
        return respondTooManyRequests(endpoint, res);
      }
    }

    // check for ip
    try {
      await limiter.consumeIpPoints(req.ip ?? '');
    } catch {
      logger.error(`${req.ip}: too many request at ${endpoint}`);
      return respondTooManyRequests(endpoint, res);
    }

    return next();
  };
};
