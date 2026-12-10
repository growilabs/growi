import type { IUserHasId } from '@growi/core';
import express from 'express';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { configManager } from '~/server/service/config-manager';

import { factory } from '.';

vi.mock('~/features/mcp-server/server/routes/mcp', () => ({
  release: vi.fn(),
}));

const ENDPOINT = '/_api/v3/mcp-settings';
const USERNAME_PREFIX = 'get-mcp-settings-integ';

describe('GET /_api/v3/mcp-settings', () => {
  let crowi: Crowi;
  let admin: IUserHasId;
  let nonAdmin: IUserHasId;

  const buildApp = (user?: IUserHasId): express.Express => {
    addCustomFunctionToResponse(express);
    const app = express();
    app.use(express.json());
    if (user != null) {
      app.use((req, _res, next) => {
        Object.assign(req, { user });
        next();
      });
    }
    app.use(ENDPOINT, factory(crowi));
    return app;
  };

  beforeAll(async () => {
    crowi = await getInstance();
    admin = await crowi.models.User.create({
      name: 'Get Mcp Settings Admin',
      username: `${USERNAME_PREFIX}-admin`,
      email: `${USERNAME_PREFIX}-admin@example.com`,
      admin: true,
    });
    nonAdmin = await crowi.models.User.create({
      name: 'Get Mcp Settings User',
      username: `${USERNAME_PREFIX}-user`,
      email: `${USERNAME_PREFIX}-user@example.com`,
    });
  }, 120_000);

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'app:mcpEnabled': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await crowi.models.User.deleteMany({
      username: { $regex: `^${USERNAME_PREFIX}` },
    });
  });

  it.each([true, false])('returns the saved setting (%s)', async (enabled) => {
    await configManager.updateConfigs({ 'app:mcpEnabled': enabled });

    const res = await request(buildApp(admin)).get(ENDPOINT);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mcpEnabled: enabled });
  });

  it('returns disabled when nothing has been saved', async () => {
    const res = await request(buildApp(admin)).get(ENDPOINT);

    expect(res.body).toEqual({ mcpEnabled: false });
  });

  it('rejects a non-admin user', async () => {
    const res = await request(buildApp(nonAdmin)).get(ENDPOINT);

    expect(res.status).toBe(302);
  });

  it('rejects an unauthenticated request with 403', async () => {
    const res = await request(buildApp()).get(ENDPOINT);

    expect(res.status).toBe(403);
  });
});
