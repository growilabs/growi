import express, {
  type NextFunction,
  type Request,
  type Response,
  type Router,
} from 'express';

import {
  createEndpointLimiter,
  getRetryAfterSeconds,
} from '~/features/rate-limiter';
import type Crowi from '~/server/crowi';
import { generateUnavailableWhenMaintenanceModeMiddlewareForApi } from '~/server/middlewares/unavailable-when-maintenance-mode';
import { configManager } from '~/server/service/config-manager';
import loggerFactory from '~/utils/logger';

import { MCP_ENDPOINT_PATH } from '../../../interfaces/mcp-settings';
import type { McpCallerContext } from '../../services/caller-context';
import { isMcpAvailable } from '../../services/is-mcp-available';
import { mcpAuth } from './auth';
import { isAllowedOrigin } from './is-allowed-origin';
import { isBatchRequest } from './is-batch-request';
import { respondJsonRpcError } from './json-rpc-error-response';
import { getMcpRequestHandler, release } from './lazy-mcp-request-handler';

export { release } from './lazy-mcp-request-handler';

const logger = loggerFactory('growi:features:mcp-server:router');

// The router is prefix-mounted, which also lets trailing slashes, other
// letter cases and sub-paths in; only the exact path is the endpoint.
const isEndpointRequest = (req: Request): boolean =>
  req.originalUrl.split('?', 1)[0] === MCP_ENDPOINT_PATH;

// A failed write to the rate-limit store is answered like an exceeded limit,
// as the global rate limiter does (see research.md's Decision on not
// telling the two apart).
const isWithinLimit = async (
  res: Response,
  consume: () => Promise<void>,
): Promise<boolean> => {
  try {
    await consume();
    return true;
  } catch (rejection) {
    // Set here so that every 429 written for this rejection carries it. Absent
    // when the count could not be stored: there is no wait to report.
    const retryAfterSeconds = getRetryAfterSeconds(rejection);
    if (retryAfterSeconds != null) {
      res.setHeader('Retry-After', retryAfterSeconds);
    }
    return false;
  }
};

// Runs every check in front of the heavy layer (rate limits, Origin,
// authentication, batch). Returns the caller, or null once a rejection has
// been written.
const resolveCallerOrReject = async (
  req: Request,
  res: Response,
): Promise<McpCallerContext | null> => {
  // The bucket key includes the method, so a fixed one makes every HTTP
  // method (and X-HTTP-Method-Override) count against the same limit.
  const limiter = createEndpointLimiter({
    endpoint: MCP_ENDPOINT_PATH,
    method: 'ALL',
  });

  // The IP limit is counted and enforced only on requests rejected before a
  // user is known, so that nobody can use it up to lock out the valid tokens
  // of the same IP (see research.md's Decision on what the per-IP limit
  // counts). Returns true once the 429 has been written.
  const rejectIfIpLimitExceeded = async (): Promise<boolean> => {
    if (await isWithinLimit(res, () => limiter.consumeIpPoints(req.ip ?? ''))) {
      return false;
    }
    logger.warn(
      { ip: req.ip, reason: 'ip_rate_limited' },
      'Rejected an MCP request',
    );
    respondJsonRpcError(res, 'tooManyRequests');
    return true;
  };

  const siteUrl = configManager.getConfig('app:siteUrl') ?? '';
  if (!isAllowedOrigin(req.headers.origin, siteUrl)) {
    if (await rejectIfIpLimitExceeded()) {
      return null;
    }
    // The access logger is mounted after this router, so rejections are
    // logged here (design.md, Monitoring). The Origin is caller-controlled,
    // hence a structured field rather than part of the message.
    logger.warn(
      { ip: req.ip, reason: 'origin_mismatch', origin: req.headers.origin },
      'Rejected an MCP request',
    );
    respondJsonRpcError(res, 'forbidden');
    return null;
  }

  const auth = await mcpAuth.authenticate(req);
  if (!auth.authenticated) {
    if (await rejectIfIpLimitExceeded()) {
      return null;
    }
    logger.warn({ ip: req.ip, reason: auth.reason }, 'Rejected an MCP request');
    mcpAuth.respondAuthFailure(req, res, auth.reason);
    return null;
  }

  const { user, extra } = auth;
  if (!(await isWithinLimit(res, () => limiter.consumeUserPoints(user._id)))) {
    logger.warn(
      { ip: req.ip, reason: 'user_rate_limited', userId: String(user._id) },
      'Rejected an MCP request',
    );
    respondJsonRpcError(res, 'tooManyRequests');
    return null;
  }

  if (isBatchRequest(req.body)) {
    respondJsonRpcError(res, 'invalidRequest');
    return null;
  }

  return { user, ip: req.ip, endpoint: MCP_ENDPOINT_PATH, extra };
};

// The processing order in front of the heavy layer (design.md, System Flows).
// An unavailable endpoint falls through as an unknown path.
const serveEndpointRequest = async (
  crowi: Crowi,
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  if (!isMcpAvailable()) {
    release();
    next();
    return;
  }

  const caller = await resolveCallerOrReject(req, res);
  if (caller == null) {
    return;
  }
  const handler = await getMcpRequestHandler(crowi);
  await handler.handle(req, res, caller);
};

export const factory = (crowi: Crowi): Router => {
  const router = express.Router();

  router.use(generateUnavailableWhenMaintenanceModeMiddlewareForApi(crowi));

  router.use(async (req: Request, res: Response, next: NextFunction) => {
    if (!isEndpointRequest(req)) {
      next();
      return;
    }

    // Express 4 does not handle a rejected async middleware, so everything
    // after the route match runs inside this try.
    try {
      await serveEndpointRequest(crowi, req, res, next);
    } catch (err) {
      logger.error({ err }, 'Failed to serve an MCP request');
      if (res.headersSent) {
        res.end();
        return;
      }
      respondJsonRpcError(res, 'internalError');
    }
  });

  return router;
};
