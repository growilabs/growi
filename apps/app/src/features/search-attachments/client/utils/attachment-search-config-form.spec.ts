import type {
  AttachmentSearchConfig,
  AttachmentSearchConfigUpdate,
} from '../../interfaces/attachment-search';
import {
  buildConfigUpdate,
  type ConfigFormValues,
  shouldShowReindexGuidance,
  validateConfigForm,
} from './attachment-search-config-form';

const validValues: ConfigFormValues = {
  extractorUri: 'https://extractor.example.com',
  extractorTokenInput: '',
  timeoutMs: '10000',
  maxFileSizeBytes: '1048576',
};

const withValues = (
  overrides: Partial<ConfigFormValues>,
): ConfigFormValues => ({
  ...validValues,
  ...overrides,
});

describe('validateConfigForm', () => {
  test('returns no errors for valid values', () => {
    expect(validateConfigForm(validValues)).toEqual({});
  });

  describe('extractorUri', () => {
    test.each([
      '',
      'http://localhost:3004',
      'https://a.example.com/path',
    ])('accepts %j', (extractorUri) => {
      expect(validateConfigForm(withValues({ extractorUri }))).toEqual({});
    });

    test.each([
      'not a url',
      'ftp://example.com',
      'javascript:alert(1)',
      'example.com',
    ])('rejects %j as invalid_uri', (extractorUri) => {
      expect(validateConfigForm(withValues({ extractorUri }))).toEqual({
        extractorUri: 'invalid_uri',
      });
    });
  });

  describe('timeoutMs', () => {
    test.each(['1000', '600000'])('accepts the boundary %s', (timeoutMs) => {
      expect(validateConfigForm(withValues({ timeoutMs }))).toEqual({});
    });

    test.each([
      '999',
      '600001',
      '0',
      '-1000',
    ])('rejects %s as out_of_range', (timeoutMs) => {
      expect(validateConfigForm(withValues({ timeoutMs }))).toEqual({
        timeoutMs: 'out_of_range',
      });
    });

    test.each([
      '',
      'abc',
      '1500.5',
      '1e4',
    ])('rejects %j as not_integer', (timeoutMs) => {
      expect(validateConfigForm(withValues({ timeoutMs }))).toEqual({
        timeoutMs: 'not_integer',
      });
    });
  });

  describe('maxFileSizeBytes', () => {
    test.each([
      '1',
      '524288000',
    ])('accepts the boundary %s', (maxFileSizeBytes) => {
      expect(validateConfigForm(withValues({ maxFileSizeBytes }))).toEqual({});
    });

    test.each([
      '0',
      '524288001',
      '-5',
    ])('rejects %s as out_of_range', (maxFileSizeBytes) => {
      expect(validateConfigForm(withValues({ maxFileSizeBytes }))).toEqual({
        maxFileSizeBytes: 'out_of_range',
      });
    });

    test.each([
      '',
      'abc',
      '2.5',
    ])('rejects %j as not_integer', (maxFileSizeBytes) => {
      expect(validateConfigForm(withValues({ maxFileSizeBytes }))).toEqual({
        maxFileSizeBytes: 'not_integer',
      });
    });
  });

  test('reports every invalid field at once', () => {
    expect(
      validateConfigForm({
        extractorUri: 'nope',
        extractorTokenInput: '',
        timeoutMs: '1',
        maxFileSizeBytes: 'x',
      }),
    ).toEqual({
      extractorUri: 'invalid_uri',
      timeoutMs: 'out_of_range',
      maxFileSizeBytes: 'not_integer',
    });
  });
});

describe('buildConfigUpdate', () => {
  test('omits extractorToken when the token input is empty', () => {
    const body = buildConfigUpdate(validValues);
    expect(body).not.toHaveProperty('extractorToken');
  });

  test('omits extractorToken when the token input is only whitespace', () => {
    const body = buildConfigUpdate(withValues({ extractorTokenInput: '   ' }));
    expect(body).not.toHaveProperty('extractorToken');
  });

  test('includes the typed token', () => {
    const body = buildConfigUpdate(
      withValues({ extractorTokenInput: 'secret' }),
    );
    expect(body.extractorToken).toBe('secret');
  });

  test('sends null for an empty URI', () => {
    expect(
      buildConfigUpdate(withValues({ extractorUri: '' })).extractorUri,
    ).toBeNull();
    expect(
      buildConfigUpdate(withValues({ extractorUri: '  ' })).extractorUri,
    ).toBeNull();
  });

  test('converts the numeric inputs to numbers', () => {
    const expected: AttachmentSearchConfigUpdate = {
      extractorUri: 'https://extractor.example.com',
      timeoutMs: 10000,
      maxFileSizeBytes: 1048576,
    };
    expect(buildConfigUpdate(validValues)).toEqual(expected);
  });
});

describe('shouldShowReindexGuidance', () => {
  const config = (isEnabled: boolean): AttachmentSearchConfig => ({
    extractorUri: isEnabled ? 'https://extractor.example.com' : null,
    hasExtractorToken: isEnabled,
    timeoutMs: 10000,
    maxFileSizeBytes: 1048576,
    isAttachmentFullTextSearchEnabled: isEnabled,
    requiresReindex: false,
    useOnlyEnvVars: false,
  });

  test('is true when the feature changed from disabled to enabled', () => {
    expect(shouldShowReindexGuidance(config(false), config(true))).toBe(true);
  });

  test('is false while the feature stays disabled', () => {
    expect(shouldShowReindexGuidance(config(false), config(false))).toBe(false);
  });

  test('is false when the feature was already enabled', () => {
    expect(shouldShowReindexGuidance(config(true), config(true))).toBe(false);
  });

  test('is false once the feature is disabled again', () => {
    expect(shouldShowReindexGuidance(config(true), config(false))).toBe(false);
  });

  test('does not depend on which of URI and token was saved last', () => {
    const uriOnly: AttachmentSearchConfig = {
      ...config(false),
      extractorUri: 'https://extractor.example.com',
    };
    const tokenOnly: AttachmentSearchConfig = {
      ...config(false),
      hasExtractorToken: true,
    };
    expect(shouldShowReindexGuidance(uriOnly, config(true))).toBe(true);
    expect(shouldShowReindexGuidance(tokenOnly, config(true))).toBe(true);
  });
});
