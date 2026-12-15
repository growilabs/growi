import { ConfigSource, type RawConfigData } from '@growi/core/dist/interfaces';

import type { ConfigKey, ConfigValues } from './config-definition';
import { ConfigLoader } from './config-loader';
import { ConfigManager } from './config-manager';

const debug = vi.hoisted(() => vi.fn());
vi.mock('~/utils/logger', () => ({
  default: () => ({ debug }),
}));

const mockExec = vi.fn();
const mockFind = vi.fn().mockReturnValue({ exec: mockExec });

// Mock the Config model
vi.mock('../../models/config', () => ({
  Config: {
    find: mockFind,
  },
}));

describe('ConfigLoader', () => {
  let configLoader: ConfigLoader;

  beforeEach(async () => {
    configLoader = new ConfigLoader();
    vi.clearAllMocks();
  });

  describe('loadFromDB', () => {
    describe('when doc.value is empty string', () => {
      beforeEach(() => {
        const mockDocs = [
          { key: 'app:referrerPolicy' as ConfigKey, value: '' },
        ];
        mockExec.mockResolvedValue(mockDocs);
      });

      it('should return null for value', async () => {
        const config: RawConfigData<ConfigKey, ConfigValues> =
          await configLoader.loadFromDB();
        expect(config['app:referrerPolicy'].value).toBe(null);
      });
    });

    describe('when doc.value is invalid JSON', () => {
      beforeEach(() => {
        const mockDocs = [
          { key: 'app:referrerPolicy' as ConfigKey, value: '{invalid:json' },
        ];
        mockExec.mockResolvedValue(mockDocs);
      });

      it('should return null for value', async () => {
        const config: RawConfigData<ConfigKey, ConfigValues> =
          await configLoader.loadFromDB();
        expect(config['app:referrerPolicy'].value).toBe(null);
      });
    });

    describe('when doc.value is valid JSON', () => {
      const validJson = { key: 'value' };
      beforeEach(() => {
        const mockDocs = [
          {
            key: 'app:referrerPolicy' as ConfigKey,
            value: JSON.stringify(validJson),
          },
        ];
        mockExec.mockResolvedValue(mockDocs);
      });

      it('should return parsed value', async () => {
        const config: RawConfigData<ConfigKey, ConfigValues> =
          await configLoader.loadFromDB();
        expect(config['app:referrerPolicy'].value).toEqual(validJson);
      });
    });

    describe('when doc.value is null', () => {
      beforeEach(() => {
        const mockDocs = [
          { key: 'app:referrerPolicy' as ConfigKey, value: null },
        ];
        mockExec.mockResolvedValue(mockDocs);
      });

      it('should return null for value', async () => {
        const config: RawConfigData<ConfigKey, ConfigValues> =
          await configLoader.loadFromDB();
        expect(config['app:referrerPolicy'].value).toBe(null);
      });
    });
  });

  describe('Google OAuth environment configuration', () => {
    const idKey = 'security:passport-google:clientId';
    const secretKey = 'security:passport-google:clientSecret';
    const enabledKey = 'security:passport-google:isEnabled';

    beforeEach(() => {
      vi.stubEnv('OAUTH_GOOGLE_CLIENT_ID', 'test-google-id');
      vi.stubEnv('OAUTH_GOOGLE_CLIENT_SECRET', 'test-google-secret');
      mockExec.mockResolvedValue([]);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('loads both credentials as fallbacks without enabling Google sign-in', async () => {
      const manager = new ConfigManager();
      await manager.loadConfigs();

      expect(manager.getConfig(idKey)).toBe('test-google-id');
      expect(manager.getConfig(secretKey)).toBe('test-google-secret');
      expect(manager.getConfig(enabledKey)).toBe(false);
      expect(manager.getConfig(idKey, ConfigSource.db)).toBeUndefined();
      expect(manager.getConfig(secretKey, ConfigSource.db)).toBeUndefined();
      expect(manager.getManagedEnvVars().OAUTH_GOOGLE_CLIENT_SECRET).toBe(
        '***',
      );
    });

    it('keeps existing database settings ahead of environment values', async () => {
      mockExec.mockResolvedValue([
        { key: idKey, value: JSON.stringify('stored-google-id') },
        { key: secretKey, value: JSON.stringify('stored-google-secret') },
      ]);
      const manager = new ConfigManager();
      await manager.loadConfigs();

      expect(manager.getConfig(idKey)).toBe('stored-google-id');
      expect(manager.getConfig(secretKey)).toBe('stored-google-secret');
    });

    it('logs configured environment variable names, not their values', async () => {
      await configLoader.loadFromEnv();

      expect(debug).toHaveBeenCalledWith(
        {
          configuredEnvVars: expect.arrayContaining([
            'OAUTH_GOOGLE_CLIENT_ID',
            'OAUTH_GOOGLE_CLIENT_SECRET',
          ]),
        },
        'loadFromEnv',
      );
      expect(JSON.stringify(debug.mock.calls)).not.toContain(
        'test-google-secret',
      );
    });
  });

  // ai:providers / ai:providerApiKeys are object-typed configs (defaultValue:
  // null — typeof null is 'object') that also have env vars, so the loader must
  // JSON.parse their env strings into objects. This is the contract for
  // "configuring multiple providers via environment variables only" (R5.1).
  describe('loadFromEnv (object-typed key from a JSON env var)', () => {
    const ENV_VARS = [
      'AI_PROVIDERS',
      'AI_PROVIDER_API_KEYS',
      'BULK_EXPORT_EXTERNAL_IMAGE_ALLOWED_HOSTS',
    ] as const;
    const originals = new Map(ENV_VARS.map((env) => [env, process.env[env]]));

    afterEach(() => {
      for (const env of ENV_VARS) {
        const original = originals.get(env);
        if (original === undefined) {
          delete process.env[env];
        } else {
          process.env[env] = original;
        }
      }
    });

    it('parses a JSON AI_PROVIDERS string into an object', async () => {
      process.env.AI_PROVIDERS =
        '{"openai":{"enabled":true},"azure-openai":{"enabled":true,"azureOpenaiSettings":{"resourceName":"my-res","useEntraId":true}}}';

      const config: RawConfigData<ConfigKey, ConfigValues> =
        await configLoader.loadFromEnv();

      expect(config['ai:providers'].value).toEqual({
        openai: { enabled: true },
        'azure-openai': {
          enabled: true,
          azureOpenaiSettings: { resourceName: 'my-res', useEntraId: true },
        },
      });
    });

    it('parses a JSON AI_PROVIDER_API_KEYS string into an object', async () => {
      process.env.AI_PROVIDER_API_KEYS =
        '{"openai":"sk-test","anthropic":"ant-test"}';

      const config: RawConfigData<ConfigKey, ConfigValues> =
        await configLoader.loadFromEnv();

      expect(config['ai:providerApiKeys'].value).toEqual({
        openai: 'sk-test',
        anthropic: 'ant-test',
      });
    });

    it('parses a JSON BULK_EXPORT_EXTERNAL_IMAGE_ALLOWED_HOSTS string into a string array', async () => {
      process.env.BULK_EXPORT_EXTERNAL_IMAGE_ALLOWED_HOSTS =
        '["a.example.com","*.cdn.example.net"]';

      const config: RawConfigData<ConfigKey, ConfigValues> =
        await configLoader.loadFromEnv();

      expect(config['app:bulkExportExternalImageAllowedHosts'].value).toEqual([
        'a.example.com',
        '*.cdn.example.net',
      ]);
    });

    it('falls back to null on malformed JSON (fail-soft, no boot crash)', async () => {
      process.env.AI_PROVIDERS = '{not valid json';

      const config: RawConfigData<ConfigKey, ConfigValues> =
        await configLoader.loadFromEnv();

      expect(config['ai:providers'].value).toBeNull();
    });

    it('uses the null default when the env var is unset (= AI not configured)', async () => {
      delete process.env.AI_PROVIDERS;

      const config: RawConfigData<ConfigKey, ConfigValues> =
        await configLoader.loadFromEnv();

      expect(config['ai:providers'].value).toBeNull();
    });
  });
});
