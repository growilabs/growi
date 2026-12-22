import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import type Crowi from '~/server/crowi';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import { configManager } from '~/server/service/config-manager';
import type { ConfigKey } from '~/server/service/config-manager/config-definition';
import type { S2sMessagingService } from '~/server/service/s2s-messaging/base';

// In-memory stand-in for the configs collection, keyed by config key.
const db = vi.hoisted(() => {
  const docs = new Map<string, string>();
  const unwritableKeys = new Set<string>();
  const write = (key: string, value: string) => {
    if (unwritableKeys.has(key)) {
      throw new Error(`cannot write ${key}`);
    }
    docs.set(key, value);
  };
  return { docs, unwritableKeys, write };
});
vi.mock('~/server/models/config', () => {
  type Operation = {
    updateOne?: { filter: { key: string }; update: { value: string } };
    deleteOne?: { filter: { key: string } };
  };
  return {
    Config: {
      find: () => ({
        exec: async () =>
          Array.from(db.docs, ([key, value]) => ({ key, value })),
      }),
      updateOne: async (filter: { key: string }, update: { value: string }) =>
        db.write(filter.key, update.value),
      bulkWrite: async (operations: Operation[]) => {
        for (const { updateOne, deleteOne } of operations) {
          if (updateOne != null) {
            db.write(updateOne.filter.key, updateOne.update.value);
          }
          if (deleteOne != null) {
            db.docs.delete(deleteOne.filter.key);
          }
        }
      },
    },
  };
});
const passthrough = (_req: Request, _res: Response, next: NextFunction) =>
  next();
vi.mock('~/server/middlewares/access-token-parser', () => ({
  accessTokenParser: () => passthrough,
}));
vi.mock('~/server/middlewares/login-required', () => ({
  default: () => passthrough,
}));
vi.mock('~/server/middlewares/admin-required', () => ({
  default: () => passthrough,
}));
vi.mock('../../../middlewares/add-activity', () => ({
  generateAddActivityMiddleware:
    () => (_req: Request, res: Response, next: NextFunction) => {
      res.locals.activity = { _id: '507f1f77bcf86cd799439011' };
      next();
    },
}));

const cases: {
  provider: string;
  storageFlag: string;
  relayEnv: string;
  relayKey: ConfigKey;
  relayField: string;
  connectionPayload: Record<string, string>;
  connectionConfigs: Partial<Record<ConfigKey, string>>;
}[] = [
  {
    provider: 'aws',
    storageFlag: 'AWS_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS',
    relayEnv: 'S3_REFERENCE_FILE_WITH_RELAY_MODE',
    relayKey: 'aws:referenceFileWithRelayMode',
    relayField: 's3ReferenceFileWithRelayMode',
    connectionPayload: {
      s3Bucket: 'owned-bucket',
      s3Region: 'us-east-1',
      s3CustomEndpoint: 'https://owned.example',
      s3AccessKeyId: 'ownedkey',
      s3SecretAccessKey: 'owned-secret',
    },
    connectionConfigs: {
      'aws:s3Bucket': 'owned-bucket',
      'aws:s3Region': 'us-east-1',
      'aws:s3CustomEndpoint': 'https://owned.example',
      'aws:s3AccessKeyId': 'ownedkey',
      'aws:s3SecretAccessKey': 'owned-secret',
    },
  },
  {
    provider: 'gcs',
    storageFlag: 'GCS_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS',
    relayEnv: 'GCS_REFERENCE_FILE_WITH_RELAY_MODE',
    relayKey: 'gcs:referenceFileWithRelayMode',
    relayField: 'gcsReferenceFileWithRelayMode',
    connectionPayload: {
      gcsBucket: 'owned-bucket',
      gcsApiKeyJsonPath: '/owned/key.json',
      gcsUploadNamespace: 'owned',
    },
    connectionConfigs: {
      'gcs:bucket': 'owned-bucket',
      'gcs:apiKeyJsonPath': '/owned/key.json',
      'gcs:uploadNamespace': 'owned',
    },
  },
  {
    provider: 'azure',
    storageFlag: 'AZURE_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS',
    relayEnv: 'AZURE_REFERENCE_FILE_WITH_RELAY_MODE',
    relayKey: 'azure:referenceFileWithRelayMode',
    relayField: 'azureReferenceFileWithRelayMode',
    connectionPayload: {
      azureTenantId: 'owned-tenant',
      azureClientId: 'owned-client',
      azureClientSecret: 'owned-secret',
      azureStorageAccountName: 'owned-account',
      azureStorageContainerName: 'owned-container',
    },
    connectionConfigs: {
      'azure:tenantId': 'owned-tenant',
      'azure:clientId': 'owned-client',
      'azure:clientSecret': 'owned-secret',
      'azure:storageAccountName': 'owned-account',
      'azure:storageContainerName': 'owned-container',
    },
  },
];

const RELAY_FLAG = 'FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE';

const savedConfigs = () =>
  Object.fromEntries(
    Array.from(db.docs, ([key, value]) => [key, JSON.parse(value)]),
  );

let app: express.Application;
beforeAll(async () => {
  const crowi = mock<Crowi>({
    events: { activity: { emit: vi.fn() } },
    setUpFileUpload: vi.fn().mockResolvedValue(undefined),
    fileUploaderSwitchService: { publishUpdatedMessage: vi.fn() },
  });
  configManager.setS2sMessagingService(mock<S2sMessagingService>());
  app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    const apiRes = res as ApiV3Response;
    apiRes.apiv3 = (data) => res.json(data);
    apiRes.apiv3Err = (error, status = 500) =>
      res.status(status).json({ error });
    next();
  });
  const { setup } = await import('./file-upload-setting');
  app.use('/', setup(crowi));
});

afterEach(() => {
  db.docs.clear();
  db.unwritableKeys.clear();
  vi.unstubAllEnvs();
});

describe.each(cases)('$provider settings API', ({
  provider,
  storageFlag,
  relayEnv,
  relayKey,
  relayField,
  connectionPayload,
  connectionConfigs,
}) => {
  const prepare = async (options: {
    storageLocked: boolean;
    relayLocked: boolean;
    relayEnvValue: boolean;
    relayDbValue?: boolean;
  }) => {
    vi.stubEnv(storageFlag, String(options.storageLocked));
    vi.stubEnv(RELAY_FLAG, String(options.relayLocked));
    vi.stubEnv(relayEnv, String(options.relayEnvValue));
    if (options.relayDbValue != null) {
      db.docs.set(relayKey, JSON.stringify(options.relayDbValue));
    }
    await configManager.loadConfigs();
  };

  const save = (relayMode: { [field: string]: boolean | null }) =>
    request(app)
      .put('/')
      .send({ fileUploadType: provider, ...connectionPayload, ...relayMode });

  it.each([
    true,
    false,
  ])('refuses to change the relay mode while it is locked, and saves nothing (storage locked: %s)', async (storageLocked) => {
    await prepare({
      storageLocked,
      relayLocked: true,
      relayEnvValue: true,
    });

    const response = await save({ [relayField]: false }).expect(409);

    expect(response.body.error.code).toBe('config_locked_by_env_vars');
    expect(savedConfigs()).toEqual({});
  });

  it.each([
    { label: 'missing', relayMode: {} },
    { label: 'null', relayMode: { [relayField]: null } },
  ])('saves the connection settings while the relay mode is locked, when its value is $label', async ({
    relayMode,
  }) => {
    await prepare({
      storageLocked: false,
      relayLocked: true,
      relayEnvValue: true,
      relayDbValue: false,
    });

    const response = await save(relayMode).expect(200);

    expect(savedConfigs()).toEqual({
      'app:fileUploadType': provider,
      ...connectionConfigs,
      [relayKey]: false,
    });
    expect(response.body.responseParams[relayField]).toBe(true);
  });

  it('brings back the relay mode saved before the lock once the lock is removed', async () => {
    await prepare({
      storageLocked: false,
      relayLocked: true,
      relayEnvValue: false,
      relayDbValue: true,
    });
    await save({}).expect(200);

    vi.stubEnv(RELAY_FLAG, 'false');
    await configManager.loadConfigs();

    expect(configManager.getConfig(relayKey)).toBe(true);
  });

  it('saves the storage type and the relay mode when only the storage is locked', async () => {
    await prepare({
      storageLocked: true,
      relayLocked: false,
      relayEnvValue: true,
    });

    const response = await save({ [relayField]: false }).expect(200);

    expect(savedConfigs()).toEqual({
      'app:fileUploadType': provider,
      [relayKey]: false,
    });
    expect(response.body.responseParams[relayField]).toBe(false);
  });

  it('saves everything when nothing is locked', async () => {
    await prepare({
      storageLocked: false,
      relayLocked: false,
      relayEnvValue: true,
    });

    const response = await save({ [relayField]: false }).expect(200);

    expect(savedConfigs()).toEqual({
      'app:fileUploadType': provider,
      ...connectionConfigs,
      [relayKey]: false,
    });
    expect(response.body.responseParams[relayField]).toBe(false);
  });

  it.each([
    { label: 'missing', relayMode: {} },
    { label: 'null', relayMode: { [relayField]: null } },
  ])('keeps the saved relay mode when the request value is $label', async ({
    relayMode,
  }) => {
    await prepare({
      storageLocked: false,
      relayLocked: false,
      relayEnvValue: false,
      relayDbValue: true,
    });

    const response = await save(relayMode).expect(200);

    expect(savedConfigs()).toEqual({
      'app:fileUploadType': provider,
      ...connectionConfigs,
      [relayKey]: true,
    });
    expect(response.body.responseParams[relayField]).toBe(true);
  });

  it.each([
    true,
    false,
  ])('responds with an error when saving the relay mode fails (storage locked: %s)', async (storageLocked) => {
    await prepare({
      storageLocked,
      relayLocked: false,
      relayEnvValue: false,
    });
    db.unwritableKeys.add(relayKey);

    const response = await save({ [relayField]: true }).expect(500);

    expect(response.body.error.code).toBe('update-fileUploadType-failed');
  });

  it('does not save the relay mode when saving the connection settings fails', async () => {
    await prepare({
      storageLocked: false,
      relayLocked: false,
      relayEnvValue: false,
    });
    for (const key of Object.keys(connectionConfigs)) {
      db.unwritableKeys.add(key);
    }

    const response = await save({ [relayField]: true }).expect(500);

    expect(response.body.error.code).toBe('update-fileUploadType-failed');
    expect(savedConfigs()).not.toHaveProperty(relayKey);
  });
});

it.each([
  'local',
  'gridfs',
])('saves no relay mode for %s', async (fileUploadType) => {
  await configManager.loadConfigs();

  await request(app)
    .put('/')
    .send({
      fileUploadType,
      s3ReferenceFileWithRelayMode: true,
      gcsReferenceFileWithRelayMode: true,
      azureReferenceFileWithRelayMode: true,
    })
    .expect(200);

  expect(savedConfigs()).toEqual({ 'app:fileUploadType': fileUploadType });
});
