import type {
  AttachmentSearchConfig,
  AttachmentSearchConfigUpdate,
} from '../../interfaces/attachment-search';

// Mirror the server-side limits in attachment-search-admin.ts.
export const TIMEOUT_MS_MIN = 1000;
export const TIMEOUT_MS_MAX = 600000;
export const MAX_FILE_SIZE_BYTES_MIN = 1;
export const MAX_FILE_SIZE_BYTES_MAX = 524288000;

export type ConfigFormValues = {
  readonly extractorUri: string;
  /** '' = keep the stored token */
  readonly extractorTokenInput: string;
  readonly timeoutMs: string;
  readonly maxFileSizeBytes: string;
};

export type ConfigFormErrorCode =
  | 'invalid_uri'
  | 'out_of_range'
  | 'not_integer';

export type ConfigFormErrors = Partial<
  Record<keyof ConfigFormValues, ConfigFormErrorCode>
>;

const INTEGER_PATTERN = /^-?\d+$/;

const isHttpUrl = (value: string): boolean => {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
};

const validateInteger = (
  raw: string,
  min: number,
  max: number,
): ConfigFormErrorCode | undefined => {
  const trimmed = raw.trim();
  if (!INTEGER_PATTERN.test(trimmed)) {
    return 'not_integer';
  }
  const value = Number(trimmed);
  return value < min || value > max ? 'out_of_range' : undefined;
};

export const validateConfigForm = (
  values: ConfigFormValues,
): ConfigFormErrors => {
  const uri = values.extractorUri.trim();
  const uriError: ConfigFormErrorCode | undefined =
    uri !== '' && !isHttpUrl(uri) ? 'invalid_uri' : undefined;
  const timeoutError = validateInteger(
    values.timeoutMs,
    TIMEOUT_MS_MIN,
    TIMEOUT_MS_MAX,
  );
  const sizeError = validateInteger(
    values.maxFileSizeBytes,
    MAX_FILE_SIZE_BYTES_MIN,
    MAX_FILE_SIZE_BYTES_MAX,
  );

  return {
    ...(uriError != null && { extractorUri: uriError }),
    ...(timeoutError != null && { timeoutMs: timeoutError }),
    ...(sizeError != null && { maxFileSizeBytes: sizeError }),
  };
};

export const buildConfigUpdate = (
  values: ConfigFormValues,
): AttachmentSearchConfigUpdate => {
  const uri = values.extractorUri.trim();
  // The server deletes the stored token on a whitespace-only string, so a blank
  // input must leave the field out rather than send it.
  const hasTokenInput = values.extractorTokenInput.trim() !== '';

  return {
    extractorUri: uri === '' ? null : uri,
    ...(hasTokenInput && { extractorToken: values.extractorTokenInput }),
    timeoutMs: Number(values.timeoutMs.trim()),
    maxFileSizeBytes: Number(values.maxFileSizeBytes.trim()),
  };
};

export const shouldShowReindexGuidance = (
  before: AttachmentSearchConfig,
  current: AttachmentSearchConfig,
): boolean =>
  !before.isAttachmentFullTextSearchEnabled &&
  current.isAttachmentFullTextSearchEnabled;
