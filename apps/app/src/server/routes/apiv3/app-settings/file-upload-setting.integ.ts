import { ConfigSource, toNonBlankString } from '@growi/core/dist/interfaces';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import type Crowi from '~/server/crowi';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import { configManager } from '~/server/service/config-manager';
import type { S2sMessagingService } from '~/server/service/s2s-messaging/base';

const mockActivityId = '507f1f77bcf86cd799439011';

// Passthrough middleware for testing - skips authentication
const passthroughMiddleware = (
  _req: Request,
  _res: Response,
  next: NextFunction,
) => next();

// Add activity middleware mock - sets activity in res.locals
const mockAddActivityMiddleware = (
  _req: Request,
  res: Response,
  next: NextFunction,
) => {
  res.locals = res.locals || {};
  res.locals.activity = { _id: mockActivityId };
  next();
};

// Mock middlewares using vi.mock (hoisted to top)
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

describe('file-upload-setting route', () => {
  let app: express.Application;
  let crowiMock: Crowi;

  beforeEach(async () => {
    // Initialize configManager for each test
    const s2sMessagingServiceMock = mock<S2sMessagingService>();
    configManager.setS2sMessagingService(s2sMessagingServiceMock);
    await configManager.loadConfigs();

    // Mock crowi instance
    crowiMock = mock<Crowi>({
      events: {
        activity: {
          emit: vi.fn(),
        },
      },
      setUpFileUpload: vi.fn().mockResolvedValue(undefined),
      fileUploaderSwitchService: {
        publishUpdatedMessage: vi.fn(),
      },
    });

    // Setup express app
    app = express();
    app.use(express.json());

    // Mock apiv3 response methods
    app.use((_req, res, next) => {
      const apiRes = res as ApiV3Response;
      apiRes.apiv3 = (data) => res.json(data);
      apiRes.apiv3Err = (error, statusCode = 500) =>
        res.status(statusCode).json({ error });
      next();
    });

    // Import and mount the actual router using dynamic import
    const { setup: setupFileUploadSetting } = await import(
      './file-upload-setting'
    );
    const fileUploadSettingRouter = setupFileUploadSetting(crowiMock);
    app.use('/', fileUploadSettingRouter);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('should update file upload type to local', async () => {
    const response = await request(app)
      .put('/')
      .send({
        fileUploadType: 'local',
      })
      .expect(200);

    expect(response.body.responseParams).toBeDefined();
    expect(response.body.responseParams.fileUploadType).toBe('local');
    expect(crowiMock.setUpFileUpload).toHaveBeenCalledWith(true);
  });

  describe('AWS settings', () => {
    const setupAwsSecret = async (secret: string) => {
      await configManager.updateConfigs({
        'app:fileUploadType': 'aws',
        'aws:s3SecretAccessKey': toNonBlankString(secret),
        'aws:s3Region': toNonBlankString('us-west-2'),
        'aws:s3Bucket': toNonBlankString('existing-bucket'),
      });
      await configManager.loadConfigs();
    };

    it('should update s3SecretAccessKey when new value is provided in request', async () => {
      const existingSecret = 'existing-secret-key-12345';
      await setupAwsSecret(existingSecret);

      expect(configManager.getConfig('aws:s3SecretAccessKey')).toBe(
        existingSecret,
      );

      const newSecret = 'new-secret-key-67890';
      const response = await request(app)
        .put('/')
        .send({
          fileUploadType: 'aws',
          s3Region: 'us-east-1',
          s3Bucket: 'test-bucket',
          s3SecretAccessKey: newSecret,
          s3ReferenceFileWithRelayMode: false,
        })
        .expect(200);

      await configManager.loadConfigs();

      expect(configManager.getConfig('aws:s3SecretAccessKey')).toBe(newSecret);
      expect(response.body.responseParams.fileUploadType).toBe('aws');
    });
  });

  describe('GCS settings', () => {
    const setupGcsSecret = async (apiKeyPath: string) => {
      await configManager.updateConfigs({
        'app:fileUploadType': 'gcs',
        'gcs:apiKeyJsonPath': toNonBlankString(apiKeyPath),
        'gcs:bucket': toNonBlankString('existing-bucket'),
      });
      await configManager.loadConfigs();
    };

    it('should update gcsApiKeyJsonPath when new value is provided in request', async () => {
      const existingApiKeyPath = '/path/to/existing-api-key.json';
      await setupGcsSecret(existingApiKeyPath);

      expect(configManager.getConfig('gcs:apiKeyJsonPath')).toBe(
        existingApiKeyPath,
      );

      const newApiKeyPath = '/path/to/new-api-key.json';
      const response = await request(app)
        .put('/')
        .send({
          fileUploadType: 'gcs',
          gcsBucket: 'test-bucket',
          gcsApiKeyJsonPath: newApiKeyPath,
          gcsReferenceFileWithRelayMode: false,
        })
        .expect(200);

      await configManager.loadConfigs();

      expect(configManager.getConfig('gcs:apiKeyJsonPath')).toBe(newApiKeyPath);
      expect(response.body.responseParams.fileUploadType).toBe('gcs');
    });
  });

  describe('Azure settings', () => {
    const setupAzureSecret = async (secret: string) => {
      await configManager.updateConfigs({
        'app:fileUploadType': 'azure',
        'azure:clientSecret': toNonBlankString(secret),
        'azure:tenantId': toNonBlankString('existing-tenant-id'),
        'azure:clientId': toNonBlankString('existing-client-id'),
        'azure:storageAccountName': toNonBlankString('existingaccount'),
        'azure:storageContainerName': toNonBlankString('existing-container'),
      });
      await configManager.loadConfigs();
    };

    it('should update azureClientSecret when new value is provided in request', async () => {
      const existingSecret = 'existing-azure-secret-12345';
      await setupAzureSecret(existingSecret);

      expect(configManager.getConfig('azure:clientSecret')).toBe(
        existingSecret,
      );

      const newSecret = 'new-azure-secret-67890';
      const response = await request(app)
        .put('/')
        .send({
          fileUploadType: 'azure',
          azureTenantId: 'new-tenant-id',
          azureClientId: 'new-client-id',
          azureStorageAccountName: 'newaccount',
          azureStorageContainerName: 'new-container',
          azureClientSecret: newSecret,
          azureReferenceFileWithRelayMode: false,
        })
        .expect(200);

      await configManager.loadConfigs();

      expect(configManager.getConfig('azure:clientSecret')).toBe(newSecret);
      expect(response.body.responseParams.fileUploadType).toBe('azure');
    });
  });

  it.each([
    ['gcs', 'gcsBucket', 'GCS_BUCKET', 'envGcsBucket'],
    [
      'azure',
      'azureStorageAccountName',
      'AZURE_STORAGE_ACCOUNT_NAME',
      'envAzureStorageAccountName',
    ],
  ])('answers a save of %s with the database value and the environment variable apart', async (fileUploadType, field, envVar, envField) => {
    vi.stubEnv(envVar, 'from-env');
    await configManager.loadConfigs();

    const response = await request(app)
      .put('/')
      .send({ fileUploadType, [field]: '' })
      .expect(200);

    expect(response.body.responseParams).not.toHaveProperty(field);
    expect(response.body.responseParams[envField]).toBe('from-env');
  });

  describe.each([
    {
      fileUploadType: 'aws',
      required: { s3Region: 'us-east-1', s3Bucket: 'bucket' },
      optional: {
        s3CustomEndpoint: 'aws:s3CustomEndpoint',
        s3AccessKeyId: 'aws:s3AccessKeyId',
        s3SecretAccessKey: 'aws:s3SecretAccessKey',
      },
    },
    {
      fileUploadType: 'gcs',
      required: {},
      optional: {
        gcsApiKeyJsonPath: 'gcs:apiKeyJsonPath',
        gcsBucket: 'gcs:bucket',
        gcsUploadNamespace: 'gcs:uploadNamespace',
      },
    },
    {
      fileUploadType: 'azure',
      required: {},
      optional: {
        azureTenantId: 'azure:tenantId',
        azureClientId: 'azure:clientId',
        azureClientSecret: 'azure:clientSecret',
        azureStorageAccountName: 'azure:storageAccountName',
        azureStorageContainerName: 'azure:storageContainerName',
      },
    },
  ] as const)('optional settings of $fileUploadType', ({
    fileUploadType,
    required,
    optional,
  }) => {
    const fields = Object.entries(optional);
    const save = (params: Record<string, string>) =>
      request(app)
        .put('/')
        .send({ fileUploadType, ...required, ...params })
        .expect(200);
    const savedValues = async () => {
      await configManager.loadConfigs();
      return Object.fromEntries(
        fields.map(([field, key]) => [
          field,
          configManager.getConfig(key, ConfigSource.db),
        ]),
      );
    };
    const saved = Object.fromEntries(
      fields.map(([field]) => [
        field,
        field === 's3CustomEndpoint' ? 'https://s3.example' : 'saved',
      ]),
    );
    const blank = Object.fromEntries(fields.map(([field]) => [field, '']));

    it('are kept when missing from the request, while the one in it is changed', async () => {
      await save(saved);

      const [changed] = fields[fields.length - 1];
      await save({ [changed]: '' });

      expect(await savedValues()).toEqual({ ...saved, [changed]: undefined });
    });

    it('are removed when blank in the request', async () => {
      await save(saved);

      await save(blank);

      expect(await savedValues()).toEqual({});
    });
  });
});
