import { SCOPE } from '@growi/core/dist/interfaces';
import type { Request, RequestHandler } from 'express';

import type Crowi from '~/server/crowi';
import { accessTokenParser } from '~/server/middlewares/access-token-parser';
import adminRequiredFactory from '~/server/middlewares/admin-required';
import loginRequiredFactory from '~/server/middlewares/login-required';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import { configManager } from '~/server/service/config-manager';

import type { McpSettingsResponse } from '../../../interfaces/mcp-settings';

/**
 * @swagger
 *
 *    /mcp-settings:
 *      get:
 *        tags: [McpSettings]
 *        security:
 *          - bearer: []
 *          - accessTokenInQuery: []
 *          - accessTokenHeaderAuth: []
 *        summary: /mcp-settings
 *        description: Get whether the MCP integration is enabled.
 *        responses:
 *          200:
 *            description: The current MCP integration setting.
 *            content:
 *              application/json:
 *                schema:
 *                  type: object
 *                  required: [mcpEnabled]
 *                  properties:
 *                    mcpEnabled:
 *                      type: boolean
 */
export const getMcpSettingsFactory = (crowi: Crowi): RequestHandler[] => {
  const loginRequiredStrictly = loginRequiredFactory(crowi);
  const adminRequired = adminRequiredFactory(crowi);

  const handler = (_req: Request, res: ApiV3Response): void => {
    const response: McpSettingsResponse = {
      mcpEnabled: configManager.getConfig('app:mcpEnabled'),
    };
    res.apiv3(response);
  };

  return [
    accessTokenParser([SCOPE.READ.ADMIN.AI], { acceptLegacy: true }),
    loginRequiredStrictly,
    adminRequired,
    handler,
  ];
};
