import { parseStoredScope, toStoredScope } from './stored-backfill-scope';

const SINCE = new Date('2026-03-01T00:00:00.000Z');

describe('parseStoredScope', () => {
  it.each([
    [
      'all',
      { kind: 'all', maxPages: null, since: null, ignoreSizeCap: null },
      { kind: 'all' },
    ],
    [
      'skipped',
      { kind: 'skipped', maxPages: null, since: null, ignoreSizeCap: true },
      { kind: 'skipped', ignoreSizeCap: true },
    ],
    [
      'skipped without the opt-in',
      { kind: 'skipped', maxPages: null, since: null, ignoreSizeCap: false },
      { kind: 'skipped', ignoreSizeCap: false },
    ],
    [
      'maxPages',
      { kind: 'maxPages', maxPages: 25, since: null, ignoreSizeCap: null },
      { kind: 'maxPages', maxPages: 25 },
    ],
    [
      'since',
      { kind: 'since', maxPages: null, since: SINCE, ignoreSizeCap: null },
      { kind: 'since', since: SINCE },
    ],
  ])('reads a stored %s scope as a start scope without the unused fields', (_, stored, expected) => {
    expect(parseStoredScope(stored)).toStrictEqual(expected);
  });

  it.each([
    ['no scope', null, /unknown backfill scope/],
    [
      'an unknown kind',
      {
        kind: 'no-such-scope',
        maxPages: null,
        since: null,
        ignoreSizeCap: null,
      },
      /unknown backfill scope: no-such-scope/,
    ],
    [
      'a since scope without its date',
      { kind: 'since', maxPages: null, since: null, ignoreSizeCap: null },
      /since scope has no date/,
    ],
    [
      'a maxPages scope without its count',
      { kind: 'maxPages', maxPages: null, since: null, ignoreSizeCap: null },
      /maxPages scope is invalid/,
    ],
    [
      'a maxPages scope of zero pages',
      { kind: 'maxPages', maxPages: 0, since: null, ignoreSizeCap: null },
      /maxPages scope is invalid/,
    ],
    [
      'a maxPages scope that is not a whole number',
      { kind: 'maxPages', maxPages: 2.5, since: null, ignoreSizeCap: null },
      /maxPages scope is invalid/,
    ],
    [
      'a skipped scope without its opt-in',
      { kind: 'skipped', maxPages: null, since: null, ignoreSizeCap: null },
      /skipped scope has no ignoreSizeCap/,
    ],
  ])('refuses %s', (_, stored, message) => {
    expect(() => parseStoredScope(stored)).toThrow(message);
  });
});

describe('toStoredScope', () => {
  it.each([
    [
      'all',
      { kind: 'all' } as const,
      { kind: 'all', maxPages: null, since: null, ignoreSizeCap: null },
    ],
    [
      'maxPages',
      { kind: 'maxPages', maxPages: 25 } as const,
      { kind: 'maxPages', maxPages: 25, since: null, ignoreSizeCap: null },
    ],
    [
      'since',
      { kind: 'since', since: SINCE } as const,
      {
        kind: 'since',
        maxPages: null,
        since: { $date: '2026-03-01T00:00:00.000Z' },
        ignoreSizeCap: null,
      },
    ],
    [
      'skipped',
      { kind: 'skipped', ignoreSizeCap: true } as const,
      { kind: 'skipped', maxPages: null, since: null, ignoreSizeCap: true },
    ],
  ])('writes a %s scope with every field, unused ones null, for a raw command', (_, scope, expected) => {
    expect(toStoredScope(scope)).toStrictEqual(expected);
  });
});
