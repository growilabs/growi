import type { Document } from 'mongoose';
import { mock } from 'vitest-mock-extended';

import { GrowiArchiveImportOption } from '~/models/admin/growi-archive-import-option';
import { redactAccessTokenFromEndpoint } from '~/server/util/redact-access-token-from-endpoint';

import type { OverwriteFunction } from '../overwrite-function';
import { generateOverwriteParams } from './index';

const importOption = new GrowiArchiveImportOption('activities');

const RAW_TOKEN = 'plaintext-secret-token';

const getEndpointOverwrite = (): OverwriteFunction => {
  const params = generateOverwriteParams(
    'activities',
    'dummyUserId',
    importOption,
  );
  const overwrite = params.endpoint;
  if (typeof overwrite !== 'function') {
    throw new Error('endpoint overwrite is not a function');
  }
  return overwrite as OverwriteFunction;
};

const applyEndpointOverwrite = (value: unknown): unknown =>
  getEndpointOverwrite()(value, {
    document: mock<Document>(),
    propertyName: 'endpoint',
  });

describe('overwrite-params for activities', () => {
  it('overwrites only the endpoint property', () => {
    const params = generateOverwriteParams(
      'activities',
      'dummyUserId',
      importOption,
    );

    expect(Object.keys(params)).toEqual(['endpoint']);
  });

  it('redacts the access token in an imported endpoint', () => {
    const input = `/_api/v3/pages?foo=bar&access_token=${RAW_TOKEN}`;

    const result = applyEndpointOverwrite(input);

    expect(result).toBe(redactAccessTokenFromEndpoint(input));
    expect(result).not.toContain(RAW_TOKEN);
    expect(result).toContain('[REDACTED]');
  });

  it('keeps an endpoint without a token unchanged', () => {
    const input = '/_api/v3/pages?foo=bar';

    expect(applyEndpointOverwrite(input)).toBe(input);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['number', 123],
    ['object', { access_token: RAW_TOKEN }],
  ])('returns a non-string value (%s) unchanged', (_label, value) => {
    expect(applyEndpointOverwrite(value)).toBe(value);
  });
});
