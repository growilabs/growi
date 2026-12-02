import express from 'express';

import type Crowi from '~/server/crowi';

import { getMcpSettingsFactory } from './get-mcp-settings';
import { putMcpSettingsFactory } from './put-mcp-settings';

/**
 * Mounted under `routerForAdmin` at `/mcp-settings`. No ai-ready guard: admins
 * must be able to switch MCP on and off regardless of the AI configuration.
 */
export const factory = (crowi: Crowi): express.Router => {
  const router = express.Router();

  router.get('/', getMcpSettingsFactory(crowi));
  router.put('/', putMcpSettingsFactory(crowi));

  return router;
};
