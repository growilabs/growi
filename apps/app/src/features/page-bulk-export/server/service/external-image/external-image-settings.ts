import { ConfigSource } from '@growi/core/dist/interfaces';

import { configManager } from '~/server/service/config-manager';
import { CONFIG_DEFINITIONS } from '~/server/service/config-manager/config-definition';
import loggerFactory from '~/utils/logger';

import { type AllowedHostEntry, parseAllowedHostEntry } from './allowed-hosts';

const logger = loggerFactory(
  'growi:features:page-bulk-export:external-image:settings',
);

export type ExternalImageSettings = {
  readonly allowedHosts: readonly AllowedHostEntry[];
  readonly allowPrivateAddresses: boolean;
  readonly maxBytesPerImage: number;
  readonly maxTotalBytesPerJob: number;
  readonly maxImagesPerJob: number;
  readonly timeoutMsPerImage: number;
};

type LimitKey =
  | 'app:bulkExportExternalImageMaxBytes'
  | 'app:bulkExportExternalImageMaxTotalBytes'
  | 'app:bulkExportExternalImageMaxCount'
  | 'app:bulkExportExternalImageTimeoutMs';

const readAllowedHosts = (): AllowedHostEntry[] => {
  const raw = configManager.getConfig(
    'app:bulkExportExternalImageAllowedHosts',
  );

  // The env loader yields null for malformed JSON.
  if (!Array.isArray(raw)) {
    logger.warn(
      'The external image allowed hosts setting is not an array; treating it as empty',
    );
    return [];
  }
  return parseItems(raw);
};

const parseItems = (items: readonly unknown[]): AllowedHostEntry[] => {
  const entries: AllowedHostEntry[] = [];
  for (const item of items) {
    const result =
      typeof item === 'string' ? parseAllowedHostEntry(item) : undefined;
    if (result?.ok) {
      entries.push(result.entry);
    } else {
      logger.warn(
        { entry: item },
        'Ignoring an invalid entry in the external image allowed hosts setting',
      );
    }
  }
  return entries;
};

// AbortSignal.timeout() clamps a delay above 2^31-1 ms to 1 ms.
const MAX_TIMER_DELAY_MS = 2147483647;

const readLimit = (key: LimitKey, max = Number.MAX_SAFE_INTEGER): number => {
  const value = configManager.getConfig(key, ConfigSource.env);
  if (Number.isSafeInteger(value) && value > 0 && value <= max) return value;

  const fallback = CONFIG_DEFINITIONS[key].defaultValue;
  logger.warn(
    { key, value, fallback },
    'Invalid external image limit; using the default',
  );
  return fallback;
};

export function readExternalImageSettings(): ExternalImageSettings {
  return {
    allowedHosts: readAllowedHosts(),
    // Only an env var may open private addresses, and only a real boolean counts.
    allowPrivateAddresses:
      configManager.getConfig(
        'app:bulkExportExternalImageAllowPrivateAddresses',
        ConfigSource.env,
      ) === true,
    maxBytesPerImage: readLimit('app:bulkExportExternalImageMaxBytes'),
    maxTotalBytesPerJob: readLimit('app:bulkExportExternalImageMaxTotalBytes'),
    maxImagesPerJob: readLimit('app:bulkExportExternalImageMaxCount'),
    timeoutMsPerImage: readLimit(
      'app:bulkExportExternalImageTimeoutMs',
      MAX_TIMER_DELAY_MS,
    ),
  };
}
