import type { RawConfigData } from '@growi/core/dist/interfaces';

import type { ConfigKey, ConfigValues } from './config-definition';
import { ConfigLoader } from './config-loader';

const { loggerWarn } = vi.hoisted(() => ({ loggerWarn: vi.fn() }));

vi.mock('~/utils/logger', () => ({
  default: () => ({
    warn: loggerWarn,
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  }),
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
      vi.unstubAllEnvs();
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

    it('falls back to the null default on malformed JSON when strict mode is off', async () => {
      vi.stubEnv('CHECK_CONFIGURATION_VALUE_STRICTLY', 'false');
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

  describe('loadFromEnv value validation', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    describe('in strict mode (default)', () => {
      it('throws listing every invalid env var, without their values', async () => {
        vi.stubEnv('ELASTICSEARCH_REQUEST_TIMEOUT', '0x1F');
        vi.stubEnv('TRUST_PROXY_BOOL', 'yes');
        vi.stubEnv('AI_PROVIDER_API_KEYS', '{"openai":"sk-secret"');

        const error = await configLoader.loadFromEnv().catch((e) => e);

        expect(error).toBeInstanceOf(Error);
        expect(error.message).toContain('ELASTICSEARCH_REQUEST_TIMEOUT');
        expect(error.message).toContain('TRUST_PROXY_BOOL');
        expect(error.message).toContain('AI_PROVIDER_API_KEYS');
        expect(error.message).not.toContain('0x1F');
        expect(error.message).not.toContain('sk-secret');
      });

      it('throws on an invalid number for a config whose default is undefined', async () => {
        vi.stubEnv('SESSION_MAX_AGE', '3600abc');

        await expect(configLoader.loadFromEnv()).rejects.toThrow(
          'SESSION_MAX_AGE',
        );
      });

      it('throws when the strict mode flag itself is invalid', async () => {
        vi.stubEnv('CHECK_CONFIGURATION_VALUE_STRICTLY', 'ture');

        await expect(configLoader.loadFromEnv()).rejects.toThrow(
          'CHECK_CONFIGURATION_VALUE_STRICTLY',
        );
      });

      it('parses valid values into their declared types', async () => {
        vi.stubEnv('ELASTICSEARCH_REQUEST_TIMEOUT', '15000');
        vi.stubEnv('SESSION_MAX_AGE', '3600');
        vi.stubEnv('TRUST_PROXY_BOOL', 'false');
        vi.stubEnv('CHANGE_PROPOSAL_MAX_PROPOSALS_PER_USER_PER_DAY', '10');

        const config = await configLoader.loadFromEnv();

        expect(config['app:elasticsearchRequestTimeout'].value).toBe(15000);
        expect(config['security:sessionMaxAge'].value).toBe(3600);
        expect(config['security:trustProxyBool'].value).toBe(false);
        expect(config['changeProposal:maxProposalsPerUserPerDay'].value).toBe(
          10,
        );
      });

      // Before strict parsing, '' read as false or NaN; taking the default
      // instead would silently flip e.g. LOCAL_STRATEGY_ENABLED to true.
      it('throws on an empty value of a non-string config', async () => {
        vi.stubEnv('LOCAL_STRATEGY_ENABLED', '');
        vi.stubEnv('SESSION_MAX_AGE', '');

        const error = await configLoader.loadFromEnv().catch((e) => e);

        expect(error).toBeInstanceOf(Error);
        expect(error.message).toContain('LOCAL_STRATEGY_ENABLED');
        expect(error.message).toContain('SESSION_MAX_AGE');
      });

      it('throws on a decimal for a number config', async () => {
        vi.stubEnv('ELASTICSEARCH_VERSION', '8.11');

        await expect(configLoader.loadFromEnv()).rejects.toThrow(
          'ELASTICSEARCH_VERSION',
        );
      });
    });

    describe('in non-strict mode', () => {
      beforeEach(() => {
        vi.stubEnv('CHECK_CONFIGURATION_VALUE_STRICTLY', 'false');
      });

      it('reads an invalid env var the way it was read before strict parsing', async () => {
        vi.stubEnv('ELASTICSEARCH_REQUEST_TIMEOUT', '12abc');
        vi.stubEnv('ELASTICSEARCH_VERSION', '8.11');
        vi.stubEnv('CHANGE_PROPOSAL_IS_MOVE_ENABLED', 'yes');
        vi.stubEnv('LOCAL_STRATEGY_ENABLED', '');

        const config = await configLoader.loadFromEnv();

        expect(config['app:elasticsearchRequestTimeout'].value).toBe(12);
        expect(config['app:elasticsearchVersion'].value).toBe(8);
        expect(config['changeProposal:isMoveEnabled'].value).toBe(false);
        expect(config['security:passport-local:isEnabled'].value).toBe(false);
      });

      it('warns with the invalid env var name, without its value', async () => {
        vi.stubEnv('ELASTICSEARCH_REQUEST_TIMEOUT', '12abc');

        await configLoader.loadFromEnv();

        const warned = loggerWarn.mock.calls.flat().join('\n');
        expect(warned).toContain('ELASTICSEARCH_REQUEST_TIMEOUT');
        expect(warned).not.toContain('12abc');
      });

      it('still parses valid values', async () => {
        vi.stubEnv('ELASTICSEARCH_REQUEST_TIMEOUT', '15000');

        const config = await configLoader.loadFromEnv();

        expect(config['app:elasticsearchRequestTimeout'].value).toBe(15000);
      });
    });
  });
});
