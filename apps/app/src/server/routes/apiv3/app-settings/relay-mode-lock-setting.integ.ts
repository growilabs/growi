/**
 * The file delivery mode lock flag in GET /app-settings, against the real
 * configManager on MongoDB. Auth and the activity middleware are mocked.
 */
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import type Crowi from '~/server/crowi';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { configManager } from '~/server/service/config-manager';
import type { S2sMessagingService } from '~/server/service/s2s-messaging/base';

const mockActivityId = '507f1f77bcf86cd799439011';

const passthroughMiddleware = (
  _req: Request,
  _res: Response,
  next: NextFunction,
) => next();

const mockAddActivityMiddleware = (
  _req: Request,
  res: Response,
  next: NextFunction,
) => {
  res.locals = res.locals || {};
  res.locals.activity = { _id: mockActivityId };
  next();
};

vi.mock('~/server/middlewares/access-token-parser', () => ({
  accessTokenParser: () => passthroughMiddleware,
}));
vi.mock('~/server/middlewares/login-required', () => ({
  default: () => passthroughMiddleware,
}));
vi.mock('~/server/middlewares/admin-required', () => ({
  default: () => passthroughMiddleware,
}));
vi.mock('../../../middlewares/add-activity', () => ({
  generateAddActivityMiddleware: () => mockAddActivityMiddleware,
}));

describe('GET /app-settings useOnlyEnvVarsForRelayMode', () => {
  let app: express.Application;

  // Mounted once: index.ts creates its Router at module scope, so a second
  // setup() would stack another copy of every handler.
  beforeAll(async () => {
    configManager.setS2sMessagingService(mock<S2sMessagingService>());

    const crowiMock = mock<Crowi>({
      events: { activity: { emit: vi.fn() } },
      mailService: { isMailerSetup: false },
    });

    addCustomFunctionToResponse(express);
    app = express();
    app.use(express.json());

    const { setup } = await import('./index');
    app.use('/', setup(crowiMock));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await configManager.loadConfigs();
  });

  it.each([
    true,
    false,
  ])('reports the lock as %s when the env var is set to it', async (locked) => {
    vi.stubEnv('FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE', String(locked));
    await configManager.loadConfigs();

    const res = await request(app).get('/').expect(200);

    expect(res.body.appSettingsParams.useOnlyEnvVarsForRelayMode).toBe(locked);
  });
});
