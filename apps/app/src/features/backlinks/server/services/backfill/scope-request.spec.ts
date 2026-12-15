import { parseBackfillStartRequest } from './scope-request';

const NOW = new Date('2026-06-01T12:00:00.000Z');

describe('parseBackfillStartRequest', () => {
  it.each([
    [{ kind: 'all' }, { kind: 'all' }],
    [
      { kind: 'maxPages', maxPages: 1 },
      { kind: 'maxPages', maxPages: 1 },
    ],
    [
      { kind: 'maxPages', maxPages: 2_147_483_647 },
      { kind: 'maxPages', maxPages: 2_147_483_647 },
    ],
    [
      { kind: 'since', since: '2026-01-01T00:00:00.000Z' },
      { kind: 'since', since: new Date('2026-01-01T00:00:00.000Z') },
    ],
    [
      { kind: 'since', since: NOW.toISOString() },
      { kind: 'since', since: NOW },
    ],
    [
      { kind: 'since', since: '2026-01-01T09:00:00+09:00' },
      { kind: 'since', since: new Date('2026-01-01T00:00:00.000Z') },
    ],
    [
      { kind: 'skipped', ignoreSizeCap: false },
      { kind: 'skipped', ignoreSizeCap: false },
    ],
    [
      { kind: 'skipped', ignoreSizeCap: true },
      { kind: 'skipped', ignoreSizeCap: true },
    ],
  ])('accepts %j', (body, scope) => {
    expect(parseBackfillStartRequest(body, NOW)).toEqual({ ok: true, scope });
  });

  it.each([
    ['a missing body', undefined],
    ['an array', [{ kind: 'all' }]],
    ['an unknown kind', { kind: 'newest' }],
    ['a missing kind', { maxPages: 5 }],
    ['a page count given as a string', { kind: 'maxPages', maxPages: '5' }],
    ['a zero page count', { kind: 'maxPages', maxPages: 0 }],
    ['a negative page count', { kind: 'maxPages', maxPages: -3 }],
    ['a fractional page count', { kind: 'maxPages', maxPages: 1.5 }],
    [
      'a page count past what is stored as an Int',
      { kind: 'maxPages', maxPages: 2_147_483_648 },
    ],
    ['a missing page count', { kind: 'maxPages' }],
    ['an unparseable date', { kind: 'since', since: 'last tuesday' }],
    ['a date without a time', { kind: 'since', since: '2026-01-01' }],
    ['a date given as a number', { kind: 'since', since: 1_700_000_000_000 }],
    [
      'a date in the future',
      { kind: 'since', since: new Date(NOW.getTime() + 1).toISOString() },
    ],
    ['a field of another kind', { kind: 'all', maxPages: 5 }],
    [
      'a date beside a page count',
      { kind: 'maxPages', maxPages: 5, since: '2026-01-01T00:00:00Z' },
    ],
    ['a skipped scope without its opt-in', { kind: 'skipped' }],
    ['an opt-in given as a string', { kind: 'skipped', ignoreSizeCap: 'true' }],
    ['an opt-in on a date scope', { kind: 'all', ignoreSizeCap: true }],
    [
      'an opt-in on a since scope',
      { kind: 'since', since: '2026-01-01T00:00:00Z', ignoreSizeCap: true },
    ],
  ])('refuses %s', (_label, body) => {
    expect(parseBackfillStartRequest(body, NOW)).toMatchObject({ ok: false });
  });

  it.each([
    ['maxPages', { kind: 'maxPages', maxPages: '5' }],
    ['since', { kind: 'since', since: 'last tuesday' }],
  ])('names %s in the reason when it is invalid', (field, body) => {
    expect(parseBackfillStartRequest(body, NOW)).toMatchObject({
      ok: false,
      reason: expect.stringContaining(field),
    });
  });
});
