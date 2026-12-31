import { SCOPE } from '@growi/core/dist/interfaces';
import { ErrorV3 } from '@growi/core/dist/models';
import type { RequestHandler } from 'express';
import { body } from 'express-validator';

import { release } from '~/features/mcp-server/server/routes/mcp';
import { SupportedAction } from '~/interfaces/activity';
import type { CrowiRequest } from '~/interfaces/crowi-request';
import type Crowi from '~/server/crowi';
import { accessTokenParser } from '~/server/middlewares/access-token-parser';
import { generateAddActivityMiddleware } from '~/server/middlewares/add-activity';
import adminRequiredFactory from '~/server/middlewares/admin-required';
import { apiV3FormValidator } from '~/server/middlewares/apiv3-form-validator';
import loginRequiredFactory from '~/server/middlewares/login-required';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import { configManager } from '~/server/service/config-manager';
import loggerFactory from '~/utils/logger';

import type {
  McpSettingsResponse,
  McpSettingsUpdateRequest,
} from '../../../interfaces/mcp-settings';

const logger = loggerFactory(
  'growi:features:mcp-server:routes:admin-mcp-settings:put-mcp-settings',
);

const updateMcpSettingsValidators = [
  body('mcpEnabled').isBoolean({ strict: true }),
];

/**
 * @swagger
 *
 *    /mcp-settings:
 *      put:
 *        tags: [McpSettings]
 *        security:
 *          - bearer: []
 *          - accessTokenInQuery: []
 *          - accessTokenHeaderAuth: []
 *        summary: /mcp-settings
 *        description: Enable or disable the MCP integration.
 *        requestBody:
 *          required: true
 *          content:
 *            application/json:
 *              schema:
 *                type: object
 *                required: [mcpEnabled]
 *                properties:
 *                  mcpEnabled:
 *                    type: boolean
 *        responses:
 *          200:
 *            description: The saved MCP integration setting.
 *            content:
 *              application/json:
 *                schema:
 *                  type: object
 *                  required: [mcpEnabled]
 *                  properties:
 *                    mcpEnabled:
 *                      type: boolean
 *          400:
 *            description: Invalid request body.
 *          500:
 *            description: Failed to update the MCP settings.
 */
export const putMcpSettingsFactory = (crowi: Crowi): RequestHandler[] => {
  const activityEvent = crowi.events.activity;

  const loginRequiredStrictly = loginRequiredFactory(crowi);
  const adminRequired = adminRequiredFactory(crowi);
  const addActivity = generateAddActivityMiddleware();

  const handler = async (
    req: CrowiRequest,
    res: ApiV3Response,
  ): Promise<void> => {
    const { mcpEnabled }: McpSettingsUpdateRequest = req.body;

    try {
      await configManager.updateConfigs({ 'app:mcpEnabled': mcpEnabled });

      if (!mcpEnabled) {
        release();
      }

      // emit before res.apiv3() — see rules/activity-recording.md
      activityEvent.emit('update', res.locals.activity._id, {
        action: SupportedAction.ACTION_ADMIN_MCP_SETTING_UPDATE,
      });

      const response: McpSettingsResponse = { mcpEnabled };
      res.apiv3(response);
    } catch (err) {
      logger.error('Failed to update MCP settings', err);
      res.apiv3Err(new ErrorV3('Failed to update MCP settings'), 500);
    }
  };

  return [
    accessTokenParser([SCOPE.WRITE.ADMIN.AI], { acceptLegacy: true }),
    loginRequiredStrictly,
    adminRequired,
    addActivity,
    ...updateMcpSettingsValidators,
    apiV3FormValidator,
    handler,
  ];
};
