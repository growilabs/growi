import {
  toReextractErrorResult,
  toReextractSuccessResult,
} from './reextract-result';

describe('toReextractSuccessResult', () => {
  it('returns the outcome kind of a 200 response', () => {
    expect(toReextractSuccessResult({ outcome: { kind: 'success' } })).toEqual({
      ok: true,
      kind: 'success',
    });
    expect(
      toReextractSuccessResult({ outcome: { kind: 'encrypted' } }),
    ).toEqual({ ok: true, kind: 'encrypted' });
  });

  it.each([
    ['null body', null],
    ['no outcome', {}],
    ['unknown kind', { outcome: { kind: 'brandNew' } }],
    ['non-string kind', { outcome: { kind: 1 } }],
  ])('treats %s as unknown', (_name, body) => {
    expect(toReextractSuccessResult(body)).toEqual({
      ok: false,
      code: 'unknown',
    });
  });
});

describe('toReextractErrorResult', () => {
  it.each([
    'notfound_or_forbidden',
    'reextract_timeout',
    'reextract_failed',
    'feature_disabled',
  ])('maps the error code %s as is', (code) => {
    expect(toReextractErrorResult([{ code, message: 'x' }])).toEqual({
      ok: false,
      code,
    });
  });

  it('maps the rate limiter code to too_many_requests', () => {
    expect(
      toReextractErrorResult([{ code: 'too-many-requests', message: 'x' }]),
    ).toEqual({ ok: false, code: 'too_many_requests' });
  });

  it.each([
    ['internal_server_error', [{ code: 'internal_server_error' }]],
    ['unauthorized', [{ code: 'unauthorized' }]],
    ['an unrecognized code', [{ code: 'something_else' }]],
    ['an error without a code', [{ message: 'oops' }]],
    ['an empty errors array', []],
    ['a non-array rejection', new Error('network')],
    ['undefined', undefined],
  ])('maps %s to unknown', (_name, error) => {
    expect(toReextractErrorResult(error)).toEqual({
      ok: false,
      code: 'unknown',
    });
  });

  it('uses the first recognized code when several errors are present', () => {
    expect(
      toReextractErrorResult([{ code: 'zzz' }, { code: 'reextract_timeout' }]),
    ).toEqual({ ok: false, code: 'reextract_timeout' });
  });
});
