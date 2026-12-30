import { describe, expect, it } from 'vitest';

import { firstErrorCode } from './first-error-code';

describe('firstErrorCode', () => {
  it('returns the code of the first error in what apiv3 rejects with', () => {
    expect(
      firstErrorCode([
        { code: 'save-conflict', message: 'conflict' },
        { code: 'other', message: 'other' },
      ]),
    ).toBe('save-conflict');
  });

  it.each([
    ['an empty list of errors', []],
    ['a plain Error', new Error('network')],
    ['undefined', undefined],
    ['a malformed item', [null]],
  ])('is undefined for %s', (_label, errors) => {
    expect(firstErrorCode(errors)).toBeUndefined();
  });
});
