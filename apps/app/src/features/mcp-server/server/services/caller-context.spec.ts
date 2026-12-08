import type { IUserHasId } from '@growi/core';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { mock } from 'vitest-mock-extended';

import {
  type McpCallerContext,
  readCallerContext,
  toAuthInfo,
} from './caller-context';

const user = mock<IUserHasId>({ _id: 'user-id-1', username: 'alice' });

const buildCaller = (
  overrides: Partial<McpCallerContext> = {},
): McpCallerContext => ({
  user,
  ip: '203.0.113.7',
  endpoint: '/_api/v3/mcp',
  ...overrides,
});

describe('caller context <-> AuthInfo', () => {
  it('returns the same content after a round trip', () => {
    const caller = buildCaller();

    expect(readCallerContext(toAuthInfo(caller))).toEqual(caller);
  });

  it('passes `extra` through untouched without inspecting it', () => {
    const extra = { anything: { nested: [1, 2, 3] }, flag: true };
    const caller = buildCaller({ extra });

    const restored = readCallerContext(toAuthInfo(caller));

    expect(restored?.extra).toEqual(extra);
  });

  it('omits `extra` when the caller has none', () => {
    const restored = readCallerContext(toAuthInfo(buildCaller()));

    expect(restored).not.toBeNull();
    expect(restored).not.toHaveProperty('extra');
  });

  it('keeps an undefined ip', () => {
    const restored = readCallerContext(
      toAuthInfo(buildCaller({ ip: undefined })),
    );

    expect(restored?.ip).toBeUndefined();
  });

  describe('returns null for a value that does not have the caller shape', () => {
    const withCaller = (caller: Record<string, unknown>): AuthInfo => ({
      ...toAuthInfo(buildCaller()),
      extra: { caller },
    });
    const valid = { user, ip: '203.0.113.7', endpoint: '/_api/v3/mcp' };

    it.each<[string, AuthInfo | undefined]>([
      ['undefined authInfo', undefined],
      [
        'authInfo without extra',
        { ...toAuthInfo(buildCaller()), extra: undefined },
      ],
      [
        'authInfo with unrelated extra',
        { ...toAuthInfo(buildCaller()), extra: { other: 1 } },
      ],
      ['missing user', withCaller({ ...valid, user: undefined })],
      ['non-object user', withCaller({ ...valid, user: 'alice' })],
      [
        'user without _id',
        withCaller({ ...valid, user: { username: 'alice' } }),
      ],
      ['non-string endpoint', withCaller({ ...valid, endpoint: 42 })],
      ['non-string ip', withCaller({ ...valid, ip: 42 })],
      ['non-object extra', withCaller({ ...valid, extra: 'text' })],
      ['array extra', withCaller({ ...valid, extra: [1] })],
      ['null extra', withCaller({ ...valid, extra: null })],
    ])('%s', (_label, authInfo) => {
      expect(readCallerContext(authInfo)).toBeNull();
    });
  });

  describe('AuthInfo never carries a token value', () => {
    it('uses the same fixed token regardless of the caller', () => {
      const a = toAuthInfo(buildCaller());
      const b = toAuthInfo(
        buildCaller({
          ip: undefined,
          extra: { token: 'growi-real-looking-secret-token' },
        }),
      );

      expect(a.token).toBe(b.token);
      expect(a.token).not.toBe('');
      expect(JSON.stringify(a)).not.toMatch(/Bearer\s/i);
    });
  });
});
