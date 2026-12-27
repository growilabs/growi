import { describe, expect, it } from 'vitest';

import { parseVaultReader, readableNamespaces } from './reader-namespaces.js';

const U = 'a'.repeat(24);
const G1 = '1'.repeat(24);
const G2 = '2'.repeat(24);

describe('readableNamespaces', () => {
  it('returns public, restricted-link and the own only-me namespace for a user with no groups', () => {
    expect(readableNamespaces({ userId: U, groupIds: [] })).toEqual([
      'public',
      'restricted-link',
      `user-${U}-only-me`,
    ]);
  });

  // The order decides which namespace wins a path tie in the composed view.
  it('lists one namespace per group, in the given group order', () => {
    expect(readableNamespaces({ userId: U, groupIds: [G2, G1] })).toEqual([
      'public',
      'restricted-link',
      `group-${G2}`,
      `group-${G1}`,
      `user-${U}-only-me`,
    ]);
  });

  it('has no duplicates when a group id is repeated', () => {
    const result = readableNamespaces({ userId: U, groupIds: [G1, G1] });
    expect(new Set(result).size).toBe(result.length);
  });

  it('refuses a malformed reader', () => {
    expect(() =>
      readableNamespaces({ userId: 'x/../y', groupIds: [] }),
    ).toThrow(RangeError);
  });
});

describe('parseVaultReader', () => {
  it('accepts a well-formed reader', () => {
    expect(parseVaultReader({ userId: U, groupIds: [G1] })).toEqual({
      ok: true,
      reader: { userId: U, groupIds: [G1] },
    });
  });

  it.each([
    ['null', null],
    ['a string', 'u'],
    ['missing userId', { groupIds: [] }],
    ['short userId', { userId: 'abc', groupIds: [] }],
    ['uppercase userId', { userId: 'A'.repeat(24), groupIds: [] }],
    [
      'userId with a path separator',
      { userId: `${'a'.repeat(23)}/`, groupIds: [] },
    ],
    ['non-array groupIds', { userId: U, groupIds: G1 }],
    ['malformed group id', { userId: U, groupIds: [G1, 'nope'] }],
    ['non-string group id', { userId: U, groupIds: [123] }],
  ])('refuses %s', (_label, raw) => {
    expect(parseVaultReader(raw).ok).toBe(false);
  });
});
