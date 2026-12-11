// PROVISIONAL(remote-mcp-server-oauth): delete this file together with ./access-token-authenticator.ts.
import { faker } from '@faker-js/faker';
import type { IUserHasId } from '@growi/core';
import { SCOPE } from '@growi/core/dist/interfaces';
import express from 'express';
import type { Types } from 'mongoose';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import type Crowi from '~/server/crowi';
import type UserEvent from '~/server/events/user';
import { AccessToken } from '~/server/models/access-token';
import { UserStatus } from '~/server/models/user/conts';

import { MCP_REQUIRED_SCOPES } from '../../../services/required-scopes';
import { authenticateByAccessToken } from './access-token-authenticator';
import type { McpAuthResult } from './types';

type SentRequest = {
  readonly headers?: Record<string, string>;
  readonly query?: Record<string, string>;
  readonly body?: Record<string, unknown>;
  // Stands in for a session/passport user that an earlier middleware set.
  readonly presetUser?: IUserHasId;
};

// Runs the authenticator on a real Express request so headers, query and
// body arrive exactly as the HTTP layer parses them.
const authenticateSent = async (
  sent: SentRequest = {},
): Promise<McpAuthResult> => {
  let captured: McpAuthResult | undefined;
  let thrown: unknown;
  const app = express();
  app.use(express.json());
  app.post('/mcp', async (req, res) => {
    const authReq =
      sent.presetUser == null
        ? req
        : Object.assign(req, { user: sent.presetUser });
    try {
      captured = await authenticateByAccessToken(authReq);
    } catch (err) {
      thrown = err;
    }
    res.end();
  });

  await request(app)
    .post('/mcp')
    .set(sent.headers ?? {})
    .query(sent.query ?? {})
    .send(sent.body ?? {});

  if (captured == null) {
    // Rethrown so that a case can assert the rejection itself.
    throw thrown;
  }
  return captured;
};

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const ONE_DAY_MS = 1000 * 60 * 60 * 24;

describe('authenticateByAccessToken', () => {
  // biome-ignore lint/suspicious/noImplicitAnyLet: the User model is an untyped JS factory
  let User;

  beforeAll(async () => {
    const crowiMock = mock<Crowi>({
      events: { user: mock<UserEvent>({ on: vi.fn() }) },
    });
    const userModelFactory = (await import('~/server/models/user')).default;
    User = userModelFactory(crowiMock);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const createUser = async (
    overrides: Record<string, unknown> = {},
  ): Promise<IUserHasId & { apiToken: string }> =>
    User.create({
      name: faker.person.fullName(),
      username: faker.string.uuid(),
      password: faker.internet.password(),
      email: faker.internet.email(),
      apiToken: faker.string.alphanumeric(44),
      lang: 'en_US',
      ...overrides,
    });

  const issueToken = async (
    userId: Types.ObjectId | string,
    options: { expiredAt?: Date; scopes?: typeof MCP_REQUIRED_SCOPES } = {},
  ): Promise<string> => {
    const { token } = await AccessToken.generateToken(
      userId,
      options.expiredAt ?? new Date(Date.now() + ONE_DAY_MS),
      options.scopes ?? MCP_REQUIRED_SCOPES,
    );
    return token;
  };

  describe('when the Bearer access token is valid', () => {
    it('returns the token owner, serialised without secrets and without extra', async () => {
      const owner = await createUser({ isEmailPublished: false });
      const token = await issueToken(owner._id);

      const result = await authenticateSent({ headers: bearer(token) });

      if (!result.authenticated) {
        expect.unreachable(`expected success, got ${result.reason}`);
      }
      expect(result.user._id.toString()).toBe(owner._id.toString());
      expect(result.user.username).toBe(owner.username);
      expect(result.user).not.toHaveProperty('password');
      expect(result.user).not.toHaveProperty('apiToken');
      expect(result.user).not.toHaveProperty('email');
      expect(result).not.toHaveProperty('extra');
    });
  });

  describe('when the Bearer access token is rejected', () => {
    it('rejects an expired token as invalid_token', async () => {
      const owner = await createUser();
      const token = await issueToken(owner._id, {
        expiredAt: new Date(Date.now() - 1000),
      });

      const result = await authenticateSent({ headers: bearer(token) });

      expect(result).toEqual({ authenticated: false, reason: 'invalid_token' });
    });

    it('rejects a token without the page-read scope as invalid_token', async () => {
      const owner = await createUser();
      const token = await issueToken(owner._id, {
        scopes: [SCOPE.READ.USER_SETTINGS.INFO],
      });

      const result = await authenticateSent({ headers: bearer(token) });

      expect(result).toEqual({ authenticated: false, reason: 'invalid_token' });
    });

    it('rejects a nonexistent token as invalid_token', async () => {
      const result = await authenticateSent({
        headers: bearer(faker.string.hexadecimal({ length: 64 })),
      });

      expect(result).toEqual({ authenticated: false, reason: 'invalid_token' });
    });

    it("rejects a read-only user's token as invalid_token", async () => {
      const owner = await createUser({ readOnly: true });
      const token = await issueToken(owner._id);

      const result = await authenticateSent({ headers: bearer(token) });

      expect(result).toEqual({ authenticated: false, reason: 'invalid_token' });
    });

    it.each([
      ['REGISTERED', UserStatus.STATUS_REGISTERED],
      ['SUSPENDED', UserStatus.STATUS_SUSPENDED],
      ['DELETED', UserStatus.STATUS_DELETED],
      ['INVITED', UserStatus.STATUS_INVITED],
    ])("rejects a %s user's token as invalid_token", async (_, status) => {
      const owner = await createUser({ status });
      const token = await issueToken(owner._id);

      const result = await authenticateSent({ headers: bearer(token) });

      expect(result).toEqual({ authenticated: false, reason: 'invalid_token' });
    });

    it("rejects the user's legacy API token sent as Bearer as invalid_token", async () => {
      const owner = await createUser();

      const result = await authenticateSent({
        headers: bearer(owner.apiToken),
      });

      expect(result).toEqual({ authenticated: false, reason: 'invalid_token' });
    });
  });

  describe('when verification itself fails', () => {
    it('rejects instead of reporting the token as invalid', async () => {
      const owner = await createUser();
      const token = await issueToken(owner._id);
      vi.spyOn(AccessToken, 'findUserIdByToken').mockRejectedValue(
        new Error('connection lost'),
      );

      await expect(
        authenticateSent({ headers: bearer(token) }),
      ).rejects.toThrow('connection lost');
    });
  });

  describe('when no Bearer access token is sent', () => {
    it('ignores a valid token sent only in X-GROWI-ACCESS-TOKEN', async () => {
      const owner = await createUser();
      const token = await issueToken(owner._id);

      const result = await authenticateSent({
        headers: { 'x-growi-access-token': token },
      });

      expect(result).toEqual({ authenticated: false, reason: 'missing_token' });
    });

    it('ignores a valid token sent only in the access_token query', async () => {
      const owner = await createUser();
      const token = await issueToken(owner._id);

      const result = await authenticateSent({ query: { access_token: token } });

      expect(result).toEqual({ authenticated: false, reason: 'missing_token' });
    });

    it('ignores a valid token sent only in the access_token body field', async () => {
      const owner = await createUser();
      const token = await issueToken(owner._id);

      const result = await authenticateSent({ body: { access_token: token } });

      expect(result).toEqual({ authenticated: false, reason: 'missing_token' });
    });

    it('does not authenticate a request that already carries req.user', async () => {
      const sessionUser = await createUser();

      const result = await authenticateSent({ presetUser: sessionUser });

      expect(result).toEqual({ authenticated: false, reason: 'missing_token' });
    });
  });
});
