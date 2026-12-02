import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { Request, Response } from 'express';

import type Crowi from '~/server/crowi';
import loggerFactory from '~/utils/logger';

import {
  type McpCallerContext,
  toAuthInfo,
} from '../../services/caller-context';
import { createGrowiMcpServerFactory } from '../../services/mcp-server-factory';

const logger = loggerFactory('growi:features:mastra:mcp:mcp-request-handler');

// The SDK answers every failure with a fixed response itself; this is the only
// place its errors become visible. It also reports ordinary client protocol
// rejections (415, unsupported version, header/body mismatch), so warn keeps
// misbehaving clients from flooding the error log.
const reportSdkError = (error: Error): void => {
  logger.warn(error);
};

export type McpRequestHandler = {
  readonly handle: (
    req: Request,
    res: Response,
    caller: McpCallerContext,
  ) => Promise<void>;
  readonly close: () => Promise<void>;
};

export const createMcpRequestHandler = (crowi: Crowi): McpRequestHandler => {
  const sdkHandler = createMcpHandler(
    createGrowiMcpServerFactory({
      searchService: crowi.searchService,
      activityService: crowi.activityService,
      version: crowi.version,
    }),
    { legacy: 'stateless', onerror: reportSdkError },
  );
  const nodeHandler = toNodeHandler(sdkHandler, { onerror: reportSdkError });

  return {
    // toNodeHandler forwards req.auth to the factory as ctx.authInfo.
    handle: (req, res, caller) =>
      nodeHandler(
        Object.assign(req, { auth: toAuthInfo(caller) }),
        res,
        req.body,
      ),
    close: () => sdkHandler.close(),
  };
};
