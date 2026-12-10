import { ConfigSource } from '@growi/core/dist/interfaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { configManager } from '~/server/service/config-manager';

import { readExternalImageSettings } from './external-image-settings';

vi.mock('~/server/service/config-manager', () => ({
  configManager: { getConfig: vi.fn() },
}));

type Store = Record<string, unknown>;

// Mimics ConfigManager: the env source reads env only, the default source
// prefers the DB value and falls back to env. Values are deliberately
// untyped so that corrupt data can be fed in; `as never` is the one cast
// needed to satisfy getConfig's generic return type.
const givenConfig = (env: Store, db: Store = {}) => {
  vi.mocked(configManager.getConfig).mockImplementation((key, source) => {
    const value =
      source === ConfigSource.env ? env[key] : (db[key] ?? env[key]);
    return value as never;
  });
};

const HOSTS = 'app:bulkExportExternalImageAllowedHosts';
const PRIVATE = 'app:bulkExportExternalImageAllowPrivateAddresses';
const MAX_BYTES = 'app:bulkExportExternalImageMaxBytes';
const MAX_TOTAL = 'app:bulkExportExternalImageMaxTotalBytes';
const MAX_COUNT = 'app:bulkExportExternalImageMaxCount';
const TIMEOUT = 'app:bulkExportExternalImageTimeoutMs';

const DEFAULTS = {
  maxBytesPerImage: 10 * 1024 * 1024,
  maxTotalBytesPerJob: 1024 * 1024 * 1024,
  maxImagesPerJob: 2000,
  timeoutMsPerImage: 30000,
};

describe('readExternalImageSettings', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('returns the configured values when everything is valid', () => {
    givenConfig({
      [HOSTS]: ['cdn.example.com', '*.example.org'],
      [PRIVATE]: true,
      [MAX_BYTES]: 100,
      [MAX_TOTAL]: 200,
      [MAX_COUNT]: 3,
      [TIMEOUT]: 4000,
    });

    expect(readExternalImageSettings()).toEqual({
      allowedHosts: [
        { kind: 'host', host: 'cdn.example.com' },
        { kind: 'wildcard', pattern: '*.example.org' },
      ],
      allowPrivateAddresses: true,
      maxBytesPerImage: 100,
      maxTotalBytesPerJob: 200,
      maxImagesPerJob: 3,
      timeoutMsPerImage: 4000,
    });
  });

  it('returns safe defaults when nothing is configured', () => {
    givenConfig({
      [HOSTS]: [],
      [PRIVATE]: false,
      [MAX_BYTES]: DEFAULTS.maxBytesPerImage,
      [MAX_TOTAL]: DEFAULTS.maxTotalBytesPerJob,
      [MAX_COUNT]: DEFAULTS.maxImagesPerJob,
      [TIMEOUT]: DEFAULTS.timeoutMsPerImage,
    });

    expect(readExternalImageSettings()).toEqual({
      allowedHosts: [],
      allowPrivateAddresses: false,
      ...DEFAULTS,
    });
  });

  describe.each([
    ['NaN', Number.NaN],
    ['zero', 0],
    ['a negative number', -5],
    ['a non-integer', 1.5],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a string', '100'],
    ['undefined', undefined],
    ['null', null],
  ])('when a limit is %s', (_label, bad) => {
    it.each([
      [MAX_BYTES, 'maxBytesPerImage'],
      [MAX_TOTAL, 'maxTotalBytesPerJob'],
      [MAX_COUNT, 'maxImagesPerJob'],
      [TIMEOUT, 'timeoutMsPerImage'],
    ] as const)('falls back to the default for %s', (key, field) => {
      givenConfig({ [HOSTS]: [], [PRIVATE]: false, [key]: bad });

      expect(readExternalImageSettings()[field]).toBe(DEFAULTS[field]);
    });
  });

  describe('the per-image timeout', () => {
    it('falls back to the default above the 32-bit timer limit', () => {
      givenConfig({ [HOSTS]: [], [TIMEOUT]: 2147483648 });

      expect(readExternalImageSettings().timeoutMsPerImage).toBe(
        DEFAULTS.timeoutMsPerImage,
      );
    });

    it('keeps a value exactly at the 32-bit timer limit', () => {
      givenConfig({ [HOSTS]: [], [TIMEOUT]: 2147483647 });

      expect(readExternalImageSettings().timeoutMsPerImage).toBe(2147483647);
    });
  });

  describe('allowed hosts', () => {
    it('uses the DB value through the normal source', () => {
      givenConfig({ [HOSTS]: [] }, { [HOSTS]: ['cdn.example.com'] });

      expect(readExternalImageSettings().allowedHosts).toEqual([
        { kind: 'host', host: 'cdn.example.com' },
      ]);
    });

    it.each([
      ['a string', 'cdn.example.com'],
      ['an object', { host: 'cdn.example.com' }],
      ['null (malformed JSON in the env var)', null],
      ['undefined', undefined],
    ])('is empty when the value is %s', (_label, bad) => {
      givenConfig({ [HOSTS]: bad });

      expect(readExternalImageSettings().allowedHosts).toEqual([]);
    });

    it('drops invalid items and keeps the valid ones in normalized form', () => {
      givenConfig({
        [HOSTS]: [
          '  CDN.Example.COM ',
          'https://evil.example.com/path',
          42,
          null,
          '',
          '*.com',
          '203.0.113.7',
        ],
      });

      expect(readExternalImageSettings().allowedHosts).toEqual([
        { kind: 'host', host: 'cdn.example.com' },
        { kind: 'ip', address: '203.0.113.7' },
      ]);
    });
  });

  describe('values that must come only from environment variables', () => {
    it('ignores a DB value that would enable private addresses', () => {
      givenConfig({ [PRIVATE]: false }, { [PRIVATE]: true });

      expect(readExternalImageSettings().allowPrivateAddresses).toBe(false);
    });

    it('treats a non-boolean private-address value as disallowed', () => {
      givenConfig({ [PRIVATE]: 'true' });

      expect(readExternalImageSettings().allowPrivateAddresses).toBe(false);
    });

    it('ignores DB values for the limits', () => {
      givenConfig(
        {
          [MAX_BYTES]: 100,
          [MAX_TOTAL]: 200,
          [MAX_COUNT]: 3,
          [TIMEOUT]: 4000,
        },
        {
          [MAX_BYTES]: 999,
          [MAX_TOTAL]: 999,
          [MAX_COUNT]: 999,
          [TIMEOUT]: 999,
        },
      );

      const settings = readExternalImageSettings();

      expect(settings).toMatchObject({
        maxBytesPerImage: 100,
        maxTotalBytesPerJob: 200,
        maxImagesPerJob: 3,
        timeoutMsPerImage: 4000,
      });
    });
  });
});
