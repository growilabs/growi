import type { IUserHasId } from '@growi/core';
import express from 'express';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import { ActionGroupSize, SupportedAction } from '~/interfaces/activity';
import type Crowi from '~/server/crowi';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import { factory } from '.';

const { releaseMock } = vi.hoisted(() => ({ releaseMock: vi.fn() }));
vi.mock('~/features/mcp-server/server/routes/mcp', () => ({
  release: releaseMock,
}));

const ENDPOINT = '/_api/v3/mcp-settings';
const USERNAME_PREFIX = 'put-mcp-settings-integ';

const waitForActivityRows = async (
  where: { endpoint: string },
  maxWaitMs = 5000,
): Promise<Awaited<ReturnType<typeof prisma.activities.findMany>>> => {
  const startTime = Date.now();
  while (Date.now() - startTime < maxWaitMs) {
    // biome-ignore lint/performance/noAwaitInLoops: polling for a detached settle listener
    const rows = await prisma.activities.findMany({ where });
    if (rows.length > 0) {
      return rows;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`no activity row appeared for ${JSON.stringify(where)}`);
};

describe('PUT /_api/v3/mcp-settings', () => {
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
      name: 'Put Mcp Settings Admin',
      username: `${USERNAME_PREFIX}-admin`,
      email: `${USERNAME_PREFIX}-admin@example.com`,
      admin: true,
    });
    nonAdmin = await crowi.models.User.create({
      name: 'Put Mcp Settings User',
      username: `${USERNAME_PREFIX}-user`,
      email: `${USERNAME_PREFIX}-user@example.com`,
    });
  }, 120_000);

  beforeEach(async () => {
    releaseMock.mockClear();
    await prisma.activities.deleteMany({ where: { endpoint: ENDPOINT } });
    await configManager.updateConfigs(
      {
        'app:mcpEnabled': false,
        'app:auditLogEnabled': true,
        'app:auditLogActionGroupSize': ActionGroupSize.Small,
        'app:auditLogAdditionalActions':
          SupportedAction.ACTION_ADMIN_MCP_SETTING_UPDATE,
      },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await prisma.activities.deleteMany({ where: { endpoint: ENDPOINT } });
    await crowi.models.User.deleteMany({
      username: { $regex: `^${USERNAME_PREFIX}` },
    });
    await configManager.updateConfigs(
      {
        'app:mcpEnabled': undefined,
        'app:auditLogEnabled': undefined,
        'app:auditLogActionGroupSize': undefined,
        'app:auditLogAdditionalActions': undefined,
      },
      { removeIfUndefined: true },
    );
  });

  it('saves the value and returns it', async () => {
    const res = await request(buildApp(admin))
      .put(ENDPOINT)
      .send({ mcpEnabled: true });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mcpEnabled: true });
    expect(configManager.getConfig('app:mcpEnabled')).toBe(true);
  });

  it('is accepted while the site URL is unset', async () => {
    await configManager.updateConfigs(
      { 'app:siteUrl': undefined },
      { removeIfUndefined: true },
    );

    const res = await request(buildApp(admin))
      .put(ENDPOINT)
      .send({ mcpEnabled: true });

    expect(res.status).toBe(200);
  });

  it.each([
    { label: 'a missing field', payload: {} },
    { label: 'a non-boolean value', payload: { mcpEnabled: 'yes' } },
  ])('rejects $label with 400 and saves nothing', async ({ payload }) => {
    const res = await request(buildApp(admin)).put(ENDPOINT).send(payload);

    expect(res.status).toBe(400);
    expect(configManager.getConfig('app:mcpEnabled')).toBe(false);
    expect(releaseMock).not.toHaveBeenCalled();
  });

  it('rejects a non-admin user and saves nothing', async () => {
    const res = await request(buildApp(nonAdmin))
      .put(ENDPOINT)
      .send({ mcpEnabled: true });

    expect(res.status).toBe(302);
    expect(configManager.getConfig('app:mcpEnabled')).toBe(false);
  });

  it('rejects an unauthenticated request with 403 and saves nothing', async () => {
    const res = await request(buildApp())
      .put(ENDPOINT)
      .send({ mcpEnabled: true });

    expect(res.status).toBe(403);
    expect(configManager.getConfig('app:mcpEnabled')).toBe(false);
  });

  it('records the update activity with the operator', async () => {
    await request(buildApp(admin)).put(ENDPOINT).send({ mcpEnabled: true });

    const rows = await waitForActivityRows({ endpoint: ENDPOINT });
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe(
      SupportedAction.ACTION_ADMIN_MCP_SETTING_UPDATE,
    );
    expect(rows[0].userId).toBe(String(admin._id));
  });

  it('releases the retained handler when the saved value is disabled', async () => {
    await configManager.updateConfigs({ 'app:mcpEnabled': true });

    const res = await request(buildApp(admin))
      .put(ENDPOINT)
      .send({ mcpEnabled: false });

    expect(res.body).toEqual({ mcpEnabled: false });
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it('does not release when the saved value is enabled', async () => {
    await request(buildApp(admin)).put(ENDPOINT).send({ mcpEnabled: true });

    expect(releaseMock).not.toHaveBeenCalled();
  });
});
