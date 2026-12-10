/**
 * The external image allowed hosts in GET /app-settings and
 * PUT /app-settings/page-bulk-export-settings, against the real configManager
 * on MongoDB. Auth and the activity middleware are mocked; the route's own
 * gates and what ends up stored are under test.
 */
import { ConfigSource } from '@growi/core/dist/interfaces';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import type Crowi from '~/server/crowi';
import { Config } from '~/server/models/config';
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

const ENDPOINT = '/page-bulk-export-settings';

const validBody = {
  isBulkExportPagesEnabled: true,
  bulkExportDownloadExpirationSeconds: 86400,
};

describe('external image allowed hosts in the app-settings routes', () => {
  let app: express.Application;
  let envVarsLocked = false;
  const s2sMessagingServiceMock = mock<S2sMessagingService>();
  const activityEmit = vi.fn();

  const put = (body: Record<string, unknown>) =>
    request(app).put(ENDPOINT).send(body);

  // Bypasses the route's validation, as a hand-edited DB or env value would.
  const storeRawAllowedHosts = async (rawJson: string) => {
    await Config.updateOne(
      { key: 'app:bulkExportExternalImageAllowedHosts' },
      { value: rawJson },
      { upsert: true },
    );
    await configManager.loadConfigs({ source: ConfigSource.db });
  };

  const getAppSettings = async () => {
    const res = await request(app).get('/').expect(200);
    return res.body.appSettingsParams;
  };

  // Mounted once: index.ts creates its Router at module scope, so a second
  // setup() would stack another copy of every handler.
  beforeAll(async () => {
    configManager.setS2sMessagingService(s2sMessagingServiceMock);
    await configManager.loadConfigs();

    const originalGetConfig = configManager.getConfig.bind(configManager);
    vi.spyOn(configManager, 'getConfig').mockImplementation((key, source) => {
      if (
        envVarsLocked &&
        key === 'env:useOnlyEnvVars:app:bulkExportExternalImageAllowedHosts'
      ) {
        return true;
      }
      return originalGetConfig(key, source);
    });

    const crowiMock = mock<Crowi>({
      events: { activity: { emit: activityEmit } },
      mailService: { isMailerSetup: false },
    });

    addCustomFunctionToResponse(express);
    app = express();
    app.use(express.json());

    const { setup } = await import('./index');
    app.use('/', setup(crowiMock));
  });

  afterEach(async () => {
    envVarsLocked = false;
    await configManager.removeConfigs(
      [
        'app:bulkExportExternalImageAllowedHosts',
        'app:isBulkExportPagesEnabled',
        'app:bulkExportDownloadExpirationSeconds',
      ],
      { skipPubsub: true },
    );
    s2sMessagingServiceMock.publish.mockClear();
    activityEmit.mockClear();
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  describe('GET /', () => {
    it('returns an empty list and an unlocked flag by default', async () => {
      const params = await getAppSettings();

      expect(params.bulkExportExternalImageAllowedHosts).toEqual([]);
      expect(params.useOnlyEnvVarsForBulkExportExternalImageAllowedHosts).toBe(
        false,
      );
    });

    it('reports the list as pinned while the environment variables win', async () => {
      envVarsLocked = true;

      const params = await getAppSettings();

      expect(params.useOnlyEnvVarsForBulkExportExternalImageAllowedHosts).toBe(
        true,
      );
    });
  });

  describe.each([
    ['a string', '"images.example.com"'],
    ['an object', '{}'],
    ['an array with a non-string item', '["images.example.com", 42]'],
  ])('when the stored list is %s', (_label, rawJson) => {
    beforeEach(async () => {
      await storeRawAllowedHosts(rawJson);
    });

    it('GET returns an empty list', async () => {
      expect(
        (await getAppSettings()).bulkExportExternalImageAllowedHosts,
      ).toEqual([]);
    });

    it('PUT without the list answers an empty list', async () => {
      const res = await put(validBody).expect(200);

      expect(res.body.responseParams.externalImageAllowedHosts).toEqual([]);
    });
  });

  describe('PUT /page-bulk-export-settings', () => {
    it('saves the list so that GET returns it', async () => {
      const hosts = ['images.example.com', '*.cdn.example.net', '203.0.113.5'];

      const res = await put({
        ...validBody,
        externalImageAllowedHosts: hosts,
      }).expect(200);

      expect(res.body.responseParams.externalImageAllowedHosts).toEqual(hosts);
      expect(
        (await getAppSettings()).bulkExportExternalImageAllowedHosts,
      ).toEqual(hosts);
    });

    it('stores each entry in its normalized form', async () => {
      await put({
        ...validBody,
        externalImageAllowedHosts: [
          '  Images.Example.COM ',
          '*.Bücher.example',
          '2001:DB8:0:0:0:0:0:1',
        ],
      }).expect(200);

      expect(
        (await getAppSettings()).bulkExportExternalImageAllowedHosts,
      ).toEqual([
        'images.example.com',
        '*.xn--bcher-kva.example',
        '2001:db8::1',
      ]);
    });

    it('lets other instances reload the saved settings', async () => {
      await put({
        ...validBody,
        externalImageAllowedHosts: ['images.example.com'],
      }).expect(200);

      expect(s2sMessagingServiceMock.publish).toHaveBeenCalledWith(
        expect.objectContaining({ eventName: 'configUpdated' }),
      );
    });

    it('refuses invalid entries with 400, names them, and saves nothing', async () => {
      await put({
        ...validBody,
        externalImageAllowedHosts: ['images.example.com'],
      }).expect(200);

      const res = await put({
        isBulkExportPagesEnabled: false,
        bulkExportDownloadExpirationSeconds: 3600,
        externalImageAllowedHosts: [
          'ok.example.com',
          'https://evil.example.com/',
          '*',
          'f*.example.com',
        ],
      }).expect(400);

      const message: string = res.body.errors[0].message;
      expect(message).toContain('https://evil.example.com/, *, f*.example.com');
      expect(message).not.toContain('ok.example.com');

      const params = await getAppSettings();
      expect(params.bulkExportExternalImageAllowedHosts).toEqual([
        'images.example.com',
      ]);
      expect(params.isBulkExportPagesEnabled).toBe(true);
      expect(params.bulkExportDownloadExpirationSeconds).toBe(86400);
    });

    it.each([
      [
        'more than 500 entries',
        Array.from({ length: 501 }, (_, i) => `h${i}.example.com`),
      ],
      [
        'an entry longer than 255 characters',
        [`${'a'.repeat(250)}.example.com`],
      ],
      ['a non-string entry', [42]],
      ['a value that is not an array', 'images.example.com'],
    ])('refuses %s with 400', async (_label, externalImageAllowedHosts) => {
      await put({ ...validBody, externalImageAllowedHosts }).expect(400);

      expect(
        (await getAppSettings()).bulkExportExternalImageAllowedHosts,
      ).toEqual([]);
    });

    it('leaves the stored list untouched when the field is omitted', async () => {
      await put({
        ...validBody,
        externalImageAllowedHosts: ['images.example.com'],
      }).expect(200);

      const res = await put({
        isBulkExportPagesEnabled: false,
        bulkExportDownloadExpirationSeconds: 3600,
      }).expect(200);

      expect(res.body.responseParams).toEqual(
        expect.objectContaining({
          isBulkExportPagesEnabled: false,
          bulkExportDownloadExpirationSeconds: 3600,
          externalImageAllowedHosts: ['images.example.com'],
        }),
      );
      const params = await getAppSettings();
      expect(params.isBulkExportPagesEnabled).toBe(false);
      expect(params.bulkExportDownloadExpirationSeconds).toBe(3600);
      expect(params.bulkExportExternalImageAllowedHosts).toEqual([
        'images.example.com',
      ]);
    });

    it('still validates the existing fields', async () => {
      await put({
        isBulkExportPagesEnabled: 'not-a-boolean',
        bulkExportDownloadExpirationSeconds: 3600,
      }).expect(400);
    });

    describe('while the list is pinned by environment variables', () => {
      beforeEach(() => {
        envVarsLocked = true;
      });

      it('refuses a request that sends the list with 409 and saves nothing', async () => {
        const res = await put({
          isBulkExportPagesEnabled: false,
          bulkExportDownloadExpirationSeconds: 3600,
          externalImageAllowedHosts: ['images.example.com'],
        }).expect(409);

        expect(res.body.errors[0].code).toBe('config_locked_by_env_vars');
        expect(
          configManager.getConfig(
            'app:bulkExportExternalImageAllowedHosts',
            ConfigSource.db,
          ),
        ).toBeUndefined();
        expect(
          configManager.getConfig(
            'app:isBulkExportPagesEnabled',
            ConfigSource.db,
          ),
        ).toBeUndefined();
      });

      it.each([
        ['an empty list', []],
        ['null', null],
      ])('refuses %s with 409 too', async (_label, externalImageAllowedHosts) => {
        const res = await put({
          ...validBody,
          externalImageAllowedHosts,
        }).expect(409);

        expect(res.body.errors[0].code).toBe('config_locked_by_env_vars');
      });

      it('answers 409 before checking the rest of the body', async () => {
        const res = await put({
          isBulkExportPagesEnabled: 'not-a-boolean',
          externalImageAllowedHosts: ['https://evil.example.com/'],
        }).expect(409);

        expect(res.body.errors[0].code).toBe('config_locked_by_env_vars');
      });

      it('still saves the other settings when the list is omitted', async () => {
        await put({
          isBulkExportPagesEnabled: false,
          bulkExportDownloadExpirationSeconds: 3600,
        }).expect(200);

        const params = await getAppSettings();
        expect(params.isBulkExportPagesEnabled).toBe(false);
        expect(params.bulkExportDownloadExpirationSeconds).toBe(3600);
      });
    });
  });
});
