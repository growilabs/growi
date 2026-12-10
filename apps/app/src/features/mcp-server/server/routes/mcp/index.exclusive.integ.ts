import os from 'node:os';
import { faker } from '@faker-js/faker';
import type { IUserHasId } from '@growi/core';
import express from 'express';
import mongoose, { type Types } from 'mongoose';
import { RateLimiterMongo } from 'rate-limiter-flexible';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import type { SessionConfig } from '~/interfaces/session-config';
import type Crowi from '~/server/crowi';
import { setup as setupExpressInit } from '~/server/crowi/express-init';
import {
  createSessionIdGenerator,
  FIXED_SESSION_ID_PATHS,
} from '~/server/crowi/session-id';
import type UserEvent from '~/server/events/user';
import { AccessToken } from '~/server/models/access-token';
import { configManager } from '~/server/service/config-manager';

import { MCP_ENDPOINT_PATH } from '../../../interfaces/mcp-settings';
import { MCP_REQUIRED_SCOPES } from '../../services/required-scopes';
import { factory, release } from '.';
import { mcpAuth } from './auth';
import type { McpRequestHandler } from './mcp-request-handler';

// Small limits so the per-user and per-IP buckets can be exhausted in a few
// requests. endpoint-config reads the env when the router's import graph is
// first evaluated, which happens after this hoisted block.
const { MAX_REQUESTS, USERS_PER_IP } = vi.hoisted(() => {
  const limits = { MAX_REQUESTS: 3, USERS_PER_IP: 2 };
  // configManager falls back to this env for app:siteUrl.
  vi.stubEnv('APP_SITE_URL', undefined);
  vi.stubEnv('API_RATE_LIMIT_MCP_ROUTER_TEST_ENDPOINT', '/_api/v3/mcp');
  vi.stubEnv('API_RATE_LIMIT_MCP_ROUTER_TEST_METHODS', 'ALL');
  vi.stubEnv(
    'API_RATE_LIMIT_MCP_ROUTER_TEST_MAX_REQUESTS',
    String(limits.MAX_REQUESTS),
  );
  vi.stubEnv(
    'API_RATE_LIMIT_MCP_ROUTER_TEST_USERS_PER_IP',
    String(limits.USERS_PER_IP),
  );
  return limits;
});

// The heavy layer is replaced at its module boundary; the real lazy loader
// in front of it still decides when it is loaded, retained and released.
const { createMcpRequestHandlerMock } = vi.hoisted(() => ({
  createMcpRequestHandlerMock: vi.fn<(crowi: Crowi) => McpRequestHandler>(),
}));
vi.mock('./mcp-request-handler', () => ({
  createMcpRequestHandler: createMcpRequestHandlerMock,
}));

// Every logger is a recording stub, keyed by its namespace, so the router's
// own log lines can be read back.
const { loggers } = vi.hoisted(() => {
  const created = new Map<string, Record<string, ReturnType<typeof vi.fn>>>();
  return { loggers: created };
});
vi.mock('~/utils/logger', () => ({
  default: (name: string) => {
    const existing = loggers.get(name);
    if (existing != null) {
      return existing;
    }
    const stub = {
      trace: vi.fn(),
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      fatal: vi.fn(),
    };
    loggers.set(name, stub);
    return stub;
  },
}));
const ROUTER_LOGGER = 'growi:features:mcp-server:router';

const SITE_URL = 'https://wiki.example.com';
// RateLimiterMongo's default collection on the mongoose connection.
const RATE_LIMIT_COLLECTION = 'rlflx';
const ONE_DAY_MS = 1000 * 60 * 60 * 24;
const FELL_THROUGH = { fellThrough: true };
const HANDLED = { handled: true };
const PING = { jsonrpc: '2.0', id: 1, method: 'ping' };

const createHandler = (): McpRequestHandler => ({
  handle: vi.fn<McpRequestHandler['handle']>((_req, res) => {
    res.status(200).json(HANDLED);
    return Promise.resolve();
  }),
  close: vi.fn<McpRequestHandler['close']>().mockResolvedValue(undefined),
});

// Handlers the (mocked) heavy layer created, in creation order.
const createdHandler = (index: number): McpRequestHandler =>
  createMcpRequestHandlerMock.mock.results[index].value;

const flushMicrotasks = () =>
  new Promise<void>((resolve) => setImmediate(resolve));

// The router's logger is created while its module is evaluated, so it is
// looked up lazily.
const routerWarnCalls = (): unknown[][] =>
  loggers.get(ROUTER_LOGGER)?.warn.mock.calls ?? [];

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe('MCP router (routes/mcp)', () => {
  const crowi = mock<Crowi>({}, { deep: true });
  // biome-ignore lint/suspicious/noImplicitAnyLet: the User model is an untyped JS factory
  let User;

  // Mirrors the production mount: prefix-matched at the endpoint path, with
  // the body already parsed and the ordinary routes behind it.
  const buildApp = (presetUser?: IUserHasId): express.Express => {
    const app = express();
    app.use(express.json());
    if (presetUser != null) {
      // Stands in for anything upstream that might have populated req.user.
      app.use((req, _res, next) => {
        Object.assign(req, { user: presetUser });
        next();
      });
    }
    app.use(MCP_ENDPOINT_PATH, factory(crowi));
    app.use((_req, res) => {
      res.status(404).json(FELL_THROUGH);
    });
    return app;
  };

  const createUser = async (): Promise<IUserHasId> =>
    User.create({
      name: faker.person.fullName(),
      username: faker.string.uuid(),
      password: faker.internet.password(),
      email: faker.internet.email(),
      lang: 'en_US',
    });

  const issueToken = async (
    userId: Types.ObjectId | string,
    expiredAt = new Date(Date.now() + ONE_DAY_MS),
  ): Promise<string> => {
    const { token } = await AccessToken.generateToken(
      userId,
      expiredAt,
      MCP_REQUIRED_SCOPES,
    );
    return token;
  };

  const createUserWithToken = async () => {
    const user = await createUser();
    return { user, token: await issueToken(user._id) };
  };

  const setMcpConfig = (config: {
    mcpEnabled?: boolean;
    siteUrl?: string;
  }): Promise<void> =>
    configManager.updateConfigs(
      { 'app:mcpEnabled': config.mcpEnabled, 'app:siteUrl': config.siteUrl },
      { removeIfUndefined: true },
    );

  const post = (
    app: express.Express,
    options: {
      path?: string;
      headers?: Record<string, string>;
      body?: unknown;
    } = {},
  ) =>
    request(app)
      .post(options.path ?? MCP_ENDPOINT_PATH)
      .set(options.headers ?? {})
      .send((options.body ?? PING) as object);

  beforeAll(async () => {
    await configManager.loadConfigs();
    const crowiForUser = mock<Crowi>({
      events: { user: mock<UserEvent>({ on: vi.fn() }) },
    });
    const userModelFactory = (await import('~/server/models/user')).default;
    User = userModelFactory(crowiForUser);
  });

  beforeEach(async () => {
    vi.mocked(crowi.appService.isMaintenanceMode).mockReturnValue(false);
    createMcpRequestHandlerMock.mockReset();
    createMcpRequestHandlerMock.mockImplementation(createHandler);
    for (const stub of loggers.values()) {
      for (const log of Object.values(stub)) {
        log.mockClear();
      }
    }
    await setMcpConfig({ mcpEnabled: true, siteUrl: SITE_URL });
    // Every case comes from the loopback address, hence one IP bucket.
    await mongoose.connection.collection(RATE_LIMIT_COLLECTION).deleteMany({});
  });

  afterEach(async () => {
    // The loaded handler is process state; start every case without one.
    release();
    await flushMicrotasks();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await setMcpConfig({});
    vi.unstubAllEnvs();
  });

  describe('when MCP is available and the request is authenticated', () => {
    it('hands the request to the heavy layer with the caller built from the authenticated user', async () => {
      const { user, token } = await createUserWithToken();

      const res = await post(buildApp(), { headers: bearer(token) });

      expect(res.status).toBe(200);
      expect(res.body).toEqual(HANDLED);
      expect(createMcpRequestHandlerMock).toHaveBeenCalledTimes(1);
      expect(createMcpRequestHandlerMock).toHaveBeenCalledWith(crowi);
      const handler = createdHandler(0);
      const [[, , caller]] = vi.mocked(handler.handle).mock.calls;
      expect(caller.user._id.toString()).toBe(user._id.toString());
      expect(caller.ip).toEqual(expect.any(String));
      expect(caller.endpoint).toBe(MCP_ENDPOINT_PATH);
      expect(caller.extra).toBeUndefined();
    });

    it('takes the user from the authentication result, never from req.user', async () => {
      const { user, token } = await createUserWithToken();
      const otherUser = await createUser();

      await post(buildApp(otherUser), { headers: bearer(token) });

      const handler = createdHandler(0);
      const [[, , caller]] = vi.mocked(handler.handle).mock.calls;
      expect(caller.user._id.toString()).toBe(user._id.toString());
    });

    it("carries the authenticator's extra into the caller unchanged", async () => {
      const user = await createUser();
      const extra = { grant: faker.string.uuid() };
      vi.spyOn(mcpAuth, 'authenticate').mockResolvedValue({
        authenticated: true,
        user,
        extra,
      });

      await post(buildApp());

      const handler = createdHandler(0);
      const [[, , caller]] = vi.mocked(handler.handle).mock.calls;
      expect(caller.extra).toBe(extra);
    });

    it('handles the endpoint path when only a query string is added', async () => {
      const { token } = await createUserWithToken();

      const res = await post(buildApp(), {
        path: `${MCP_ENDPOINT_PATH}?foo=bar`,
        headers: bearer(token),
      });

      expect(res.body).toEqual(HANDLED);
    });

    it('accepts an Origin equal to the configured site URL', async () => {
      const { token } = await createUserWithToken();

      const res = await post(buildApp(), {
        headers: { ...bearer(token), origin: SITE_URL },
      });

      expect(res.body).toEqual(HANDLED);
    });
  });

  describe('when the path is not exactly the endpoint', () => {
    it.each([
      `${MCP_ENDPOINT_PATH}/`,
      MCP_ENDPOINT_PATH.toUpperCase(),
      `${MCP_ENDPOINT_PATH}/xxx`,
    ])('falls through for %s without loading the heavy layer', async (path) => {
      const { token } = await createUserWithToken();

      const res = await post(buildApp(), { path, headers: bearer(token) });

      expect(res.status).toBe(404);
      expect(res.body).toEqual(FELL_THROUGH);
      expect(createMcpRequestHandlerMock).not.toHaveBeenCalled();
    });

    it.each([
      `${MCP_ENDPOINT_PATH}/`,
      MCP_ENDPOINT_PATH.toUpperCase(),
      `${MCP_ENDPOINT_PATH}/xxx`,
    ])('falls through for %s even without credentials', async (path) => {
      const res = await post(buildApp(), { path });

      expect(res.status).toBe(404);
      expect(res.body).toEqual(FELL_THROUGH);
      expect(createMcpRequestHandlerMock).not.toHaveBeenCalled();
    });
  });

  describe('when MCP is not available', () => {
    it.each([
      ['disabled', { mcpEnabled: false, siteUrl: SITE_URL }],
      ['enabled without a site URL', { mcpEnabled: true }],
    ])('falls through when %s, even with a valid token, without loading the heavy layer', async (_, config) => {
      await setMcpConfig(config);
      const { token } = await createUserWithToken();

      const res = await post(buildApp(), { headers: bearer(token) });

      expect(res.status).toBe(404);
      expect(res.body).toEqual(FELL_THROUGH);
      expect(createMcpRequestHandlerMock).not.toHaveBeenCalled();
    });

    it('releases the retained handler, and recreates one once available again', async () => {
      const { token } = await createUserWithToken();
      const app = buildApp();
      await post(app, { headers: bearer(token) });
      const first = createdHandler(0);

      await setMcpConfig({ mcpEnabled: false, siteUrl: SITE_URL });
      const whileDisabled = await post(app, { headers: bearer(token) });
      await flushMicrotasks();

      expect(whileDisabled.body).toEqual(FELL_THROUGH);
      expect(first.close).toHaveBeenCalledTimes(1);

      await setMcpConfig({ mcpEnabled: true, siteUrl: SITE_URL });
      const reenabled = await post(app, { headers: bearer(token) });

      expect(reenabled.body).toEqual(HANDLED);
      expect(createMcpRequestHandlerMock).toHaveBeenCalledTimes(2);
      const second = createdHandler(1);
      expect(second).not.toBe(first);
      expect(second.handle).toHaveBeenCalledTimes(1);
    });
  });

  describe('when authentication fails', () => {
    it('answers 401 without a challenge or redirect to a session cookie and req.user but no Bearer', async () => {
      const sessionUser = await createUser();

      const res = await post(buildApp(sessionUser), {
        headers: { cookie: 'connect.sid=s%3Asession-of-a-logged-in-user' },
      });

      expect(res.status).toBe(401);
      expect(res.headers['www-authenticate']).toBeUndefined();
      expect(res.headers.location).toBeUndefined();
      expect(res.body).toMatchObject({ jsonrpc: '2.0', id: null });
    });

    it('answers the same 401 whatever the reason the token was rejected', async () => {
      const owner = await createUser();
      const expired = await issueToken(owner._id, new Date(Date.now() - 1000));
      const app = buildApp();

      const responses = await Promise.all([
        post(app),
        post(app, {
          headers: bearer(faker.string.hexadecimal({ length: 64 })),
        }),
        post(app, { headers: bearer(expired) }),
      ]);

      const shapes = responses.map((res) => ({
        status: res.status,
        body: res.body,
        wwwAuthenticate: res.headers['www-authenticate'],
      }));
      expect(shapes[0].status).toBe(401);
      expect(shapes[1]).toEqual(shapes[0]);
      expect(shapes[2]).toEqual(shapes[0]);
    });

    it('never reaches the heavy layer', async () => {
      await post(buildApp(), { headers: bearer('not-a-real-token') });

      expect(createMcpRequestHandlerMock).not.toHaveBeenCalled();
    });
  });

  describe('rejections before the heavy layer', () => {
    it('answers 503 during maintenance mode', async () => {
      vi.mocked(crowi.appService.isMaintenanceMode).mockReturnValue(true);
      const { token } = await createUserWithToken();

      const res = await post(buildApp(), { headers: bearer(token) });

      expect(res.status).toBe(503);
      expect(res.body).toEqual({ error: 'GROWI is under maintenance.' });
      expect(createMcpRequestHandlerMock).not.toHaveBeenCalled();
    });

    it('answers 403 to a cross-origin request even with a valid token', async () => {
      const { token } = await createUserWithToken();

      const res = await post(buildApp(), {
        headers: { ...bearer(token), origin: 'https://evil.example.com' },
      });

      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ jsonrpc: '2.0', id: null });
      expect(createMcpRequestHandlerMock).not.toHaveBeenCalled();
    });

    it('answers 403 to a cross-origin request before authentication is considered', async () => {
      const res = await post(buildApp(), {
        headers: { origin: 'https://evil.example.com' },
      });

      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ jsonrpc: '2.0', id: null });
    });

    it('answers 401, not 400, to an unauthenticated batch', async () => {
      const res = await post(buildApp(), {
        body: [PING, { ...PING, id: 2 }],
      });

      expect(res.status).toBe(401);
      expect(createMcpRequestHandlerMock).not.toHaveBeenCalled();
    });

    it('answers 400 to a batch without handing it to the heavy layer', async () => {
      const { token } = await createUserWithToken();

      const res = await post(buildApp(), {
        headers: bearer(token),
        body: [PING, { ...PING, id: 2 }],
      });

      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        jsonrpc: '2.0',
        error: { code: -32600 },
        id: null,
      });
      expect(createMcpRequestHandlerMock).not.toHaveBeenCalled();
    });

    it('answers 429 once a user exceeds the per-user limit while another user still passes', async () => {
      const limited = await createUserWithToken();
      const other = await createUserWithToken();
      const app = buildApp();

      for (let i = 0; i < MAX_REQUESTS; i++) {
        // biome-ignore lint/performance/noAwaitInLoops: requests are counted one after another
        const res = await post(app, { headers: bearer(limited.token) });
        expect(res.status).toBe(200);
      }
      const overLimit = await post(app, { headers: bearer(limited.token) });
      const otherUser = await post(app, { headers: bearer(other.token) });

      expect(overLimit.status).toBe(429);
      expect(overLimit.body).toMatchObject({ jsonrpc: '2.0', id: null });
      expect(otherUser.status).toBe(200);
    });

    it('tells how long to wait in Retry-After when a limit is exceeded', async () => {
      const { token } = await createUserWithToken();
      const app = buildApp();

      for (let i = 0; i < MAX_REQUESTS; i++) {
        // biome-ignore lint/performance/noAwaitInLoops: requests are counted one after another
        await post(app, { headers: bearer(token) });
      }
      const overUserLimit = await post(app, { headers: bearer(token) });
      for (let i = 0; i < MAX_REQUESTS * USERS_PER_IP; i++) {
        // biome-ignore lint/performance/noAwaitInLoops: requests are counted one after another
        await post(app);
      }
      const overIpLimit = await post(app);

      for (const res of [overUserLimit, overIpLimit]) {
        expect(res.status).toBe(429);
        const seconds = Number(res.headers['retry-after']);
        // The window is 60 seconds long.
        expect(Number.isInteger(seconds)).toBe(true);
        expect(seconds).toBeGreaterThanOrEqual(1);
        expect(seconds).toBeLessThanOrEqual(60);
      }
    });

    it('answers 429 without Retry-After when the count itself cannot be stored', async () => {
      const { token } = await createUserWithToken();
      vi.spyOn(RateLimiterMongo.prototype, 'consume').mockRejectedValue(
        new Error('store down'),
      );

      const res = await post(buildApp(), { headers: bearer(token) });

      expect(res.status).toBe(429);
      expect(res.headers['retry-after']).toBeUndefined();
    });

    it('keeps serving the other users of an IP while one user keeps sending past the per-user limit', async () => {
      const limited = await createUserWithToken();
      const other = await createUserWithToken();
      const app = buildApp();

      // More requests than the whole IP allowance, all from one user.
      for (let i = 0; i < MAX_REQUESTS * USERS_PER_IP + 1; i++) {
        // biome-ignore lint/performance/noAwaitInLoops: requests are counted one after another
        await post(app, { headers: bearer(limited.token) });
      }
      const otherUser = await post(app, { headers: bearer(other.token) });

      expect(otherUser.status).toBe(200);
    });

    it('does not count authenticated requests against the IP limit', async () => {
      const users = await Promise.all(
        Array.from({ length: USERS_PER_IP + 1 }, () => createUserWithToken()),
      );
      const app = buildApp();

      // Every user stays within the per-user limit, but together they send
      // more than the IP allowance.
      for (const { token } of users) {
        for (let i = 0; i < MAX_REQUESTS; i++) {
          // biome-ignore lint/performance/noAwaitInLoops: requests are counted one after another
          const res = await post(app, { headers: bearer(token) });
          expect(res.status).toBe(200);
        }
      }
    });

    it('counts cross-origin rejections against the IP limit', async () => {
      const app = buildApp();

      for (let i = 0; i < MAX_REQUESTS * USERS_PER_IP; i++) {
        // biome-ignore lint/performance/noAwaitInLoops: requests are counted one after another
        const res = await post(app, {
          headers: { origin: 'https://evil.example.com' },
        });
        expect(res.status).toBe(403);
      }
      const overLimit = await post(app);

      expect(overLimit.status).toBe(429);
    });

    it('counts every HTTP method against the same per-user limit', async () => {
      const { token } = await createUserWithToken();
      const app = buildApp();

      for (let i = 0; i < MAX_REQUESTS; i++) {
        // biome-ignore lint/performance/noAwaitInLoops: requests are counted one after another
        const res = await post(app, { headers: bearer(token) });
        expect(res.status).toBe(200);
      }
      const otherMethod = await request(app)
        .get(MCP_ENDPOINT_PATH)
        .set(bearer(token));

      expect(otherMethod.status).toBe(429);
    });

    it.each([
      ['unauthenticated requests', {}],
      ['cross-origin requests', { origin: 'https://evil.example.com' }],
    ])('keeps serving a valid token after %s used up the IP limit', async (_label, headers) => {
      const { token } = await createUserWithToken();
      const app = buildApp();

      for (let i = 0; i < MAX_REQUESTS * USERS_PER_IP + 1; i++) {
        // biome-ignore lint/performance/noAwaitInLoops: requests are counted one after another
        await post(app, { headers });
      }
      const rejected = await post(app, { headers });
      const authenticated = await post(app, { headers: bearer(token) });

      expect(rejected.status).toBe(429);
      expect(authenticated.status).toBe(200);
    });

    it('answers 429 to unauthenticated requests once the IP exceeds its limit', async () => {
      const app = buildApp();

      for (let i = 0; i < MAX_REQUESTS * USERS_PER_IP; i++) {
        // biome-ignore lint/performance/noAwaitInLoops: requests are counted one after another
        const res = await post(app);
        expect(res.status).toBe(401);
      }
      const overLimit = await post(app);

      expect(overLimit.status).toBe(429);
      expect(overLimit.body).toMatchObject({ jsonrpc: '2.0', id: null });
    });
  });

  describe('rejection logs', () => {
    const SECRET_TOKEN = `secret-${faker.string.hexadecimal({ length: 48 })}`;
    const EVIL_ORIGIN = 'https://evil.example.com';

    it('logs one warn with the IP and a missing-token reason for a request without a token', async () => {
      const res = await post(buildApp());

      expect(res.status).toBe(401);
      expect(routerWarnCalls()).toHaveLength(1);
      const [fields] = routerWarnCalls()[0];
      expect(fields).toMatchObject({
        ip: expect.any(String),
        reason: 'missing_token',
      });
    });

    it('logs one warn with an invalid-token reason, and never the token or the header', async () => {
      const res = await post(buildApp(), { headers: bearer(SECRET_TOKEN) });

      expect(res.status).toBe(401);
      expect(routerWarnCalls()).toHaveLength(1);
      const [fields] = routerWarnCalls()[0];
      expect(fields).toMatchObject({
        ip: expect.any(String),
        reason: 'invalid_token',
      });
      expect(JSON.stringify(routerWarnCalls())).not.toContain(SECRET_TOKEN);
      expect(Object.keys(fields as object)).not.toContain('authorization');
      expect(Object.keys(fields as object)).not.toContain('headers');
    });

    it('logs one warn with the Origin value for a cross-origin request, and never the token', async () => {
      const res = await post(buildApp(), {
        headers: { ...bearer(SECRET_TOKEN), origin: EVIL_ORIGIN },
      });

      expect(res.status).toBe(403);
      expect(routerWarnCalls()).toHaveLength(1);
      const [fields] = routerWarnCalls()[0];
      expect(fields).toMatchObject({
        ip: expect.any(String),
        reason: 'origin_mismatch',
        origin: EVIL_ORIGIN,
      });
      expect(JSON.stringify(routerWarnCalls())).not.toContain(SECRET_TOKEN);
    });

    it('writes no rejection log for an authenticated request', async () => {
      const { token } = await createUserWithToken();

      const res = await post(buildApp(), { headers: bearer(token) });

      expect(res.status).toBe(200);
      expect(routerWarnCalls()).toHaveLength(0);
    });

    it('logs one structured warn with an IP-limit reason for a 429 from the IP limit', async () => {
      const app = buildApp();
      for (let i = 0; i < MAX_REQUESTS * USERS_PER_IP; i++) {
        // biome-ignore lint/performance/noAwaitInLoops: requests are counted one after another
        await post(app);
      }
      loggers.get(ROUTER_LOGGER)?.warn.mockClear();

      const overLimit = await post(app);

      expect(overLimit.status).toBe(429);
      expect(routerWarnCalls()).toHaveLength(1);
      const [fields] = routerWarnCalls()[0];
      expect(fields).toMatchObject({
        ip: expect.any(String),
        reason: 'ip_rate_limited',
      });
    });

    it('logs one structured warn with a user-limit reason and the user id for a 429 from the user limit, and never the token', async () => {
      const { user, token } = await createUserWithToken();
      const app = buildApp();
      for (let i = 0; i < MAX_REQUESTS; i++) {
        // biome-ignore lint/performance/noAwaitInLoops: requests are counted one after another
        await post(app, { headers: bearer(token) });
      }
      loggers.get(ROUTER_LOGGER)?.warn.mockClear();

      const overLimit = await post(app, { headers: bearer(token) });

      expect(overLimit.status).toBe(429);
      expect(routerWarnCalls()).toHaveLength(1);
      const [fields] = routerWarnCalls()[0];
      expect(fields).toMatchObject({
        ip: expect.any(String),
        reason: 'user_rate_limited',
        userId: String(user._id),
      });
      expect(JSON.stringify(routerWarnCalls())).not.toContain(token);
      expect(Object.keys(fields as object)).not.toContain('headers');
    });
  });

  describe('when serving the request throws', () => {
    it('answers 500 when authentication itself rejects', async () => {
      vi.spyOn(mcpAuth, 'authenticate').mockRejectedValue(
        new Error('auth backend down'),
      );

      const res = await post(buildApp()).timeout(2000);

      expect(res.status).toBe(500);
      expect(res.body).toMatchObject({ error: { code: -32603 }, id: null });
      expect(createMcpRequestHandlerMock).not.toHaveBeenCalled();
    });

    it('answers 500 instead of leaving the request open when the availability check throws', async () => {
      vi.spyOn(configManager, 'getConfig').mockImplementation(() => {
        throw new Error('config not loaded');
      });

      const res = await post(buildApp()).timeout(2000);

      expect(res.status).toBe(500);
      expect(res.body).toMatchObject({ error: { code: -32603 }, id: null });
    });

    it('answers 500 when loading fails and loads again on the next request', async () => {
      createMcpRequestHandlerMock.mockImplementationOnce(() => {
        throw new Error('load failed');
      });
      const { token } = await createUserWithToken();
      const app = buildApp();

      const failed = await post(app, { headers: bearer(token) });
      const retried = await post(app, { headers: bearer(token) });

      expect(failed.status).toBe(500);
      expect(failed.body).toMatchObject({
        jsonrpc: '2.0',
        error: { code: -32603 },
        id: null,
      });
      expect(JSON.stringify(failed.body)).not.toContain('load failed');
      expect(retried.body).toEqual(HANDLED);
      expect(createMcpRequestHandlerMock).toHaveBeenCalledTimes(2);
    });

    it('answers 500 when handling rejects before anything was written', async () => {
      createMcpRequestHandlerMock.mockImplementation(() => ({
        ...createHandler(),
        handle: vi
          .fn<McpRequestHandler['handle']>()
          .mockRejectedValue(new Error('handle failed')),
      }));
      const { token } = await createUserWithToken();

      const res = await post(buildApp(), { headers: bearer(token) });

      expect(res.status).toBe(500);
      expect(res.body).toMatchObject({ error: { code: -32603 }, id: null });
    });

    it('ends the response when handling rejects after the headers were sent', async () => {
      createMcpRequestHandlerMock.mockImplementation(() => ({
        ...createHandler(),
        handle: vi.fn<McpRequestHandler['handle']>((_req, res) => {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.write('partial');
          return Promise.reject(new Error('write failed'));
        }),
      }));
      const { token } = await createUserWithToken();

      const res = await post(buildApp(), { headers: bearer(token) });

      expect(res.status).toBe(200);
      expect(res.text).toBe('partial');
    });
  });

  // The real global middleware chain, with the router mounted by express-init
  // itself rather than by the test.
  describe('as mounted by express-init', () => {
    const SESSION_COLLECTION = 'sessions_mcp_mount_integ';
    const SESSION_COOKIE = /connect\.sid=/;
    const META = {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientCapabilities': {},
    };
    let app: express.Express;

    const countSessions = (): Promise<number> =>
      mongoose.connection.collection(SESSION_COLLECTION).countDocuments();

    beforeAll(async () => {
      const { default: MongoStore } = await import('connect-mongo');
      const sessionConfig: SessionConfig = {
        rolling: true,
        secret: 'mcp-mount-integ-secret',
        resave: false,
        saveUninitialized: true,
        cookie: { maxAge: 60_000 },
        genid: createSessionIdGenerator(FIXED_SESSION_ID_PATHS),
        store: MongoStore.create({
          client: mongoose.connection.getClient(),
          collectionName: SESSION_COLLECTION,
        }),
      };
      // A deep mock types every field as a mock, so plain values go in via assign.
      Object.assign(crowi, {
        node_env: 'test',
        publicDir: os.tmpdir(),
        sessionConfig,
      });

      app = express();
      setupExpressInit(crowi, app);
      // Stands in for server/routes/index.js behind the global middleware.
      app.get('/a-page', (_req, res) => {
        res.end('a page');
      });
      app.use((_req, res) => {
        res.status(404).json(FELL_THROUGH);
      });
    });

    afterAll(async () => {
      await mongoose.connection.collection(SESSION_COLLECTION).drop();
    });

    it('gives an ordinary request a session cookie and a session record', async () => {
      const before = await countSessions();

      const res = await request(app).get('/a-page');

      expect(String(res.headers['set-cookie'])).toMatch(SESSION_COOKIE);
      expect(await countSessions()).toBe(before + 1);
    });

    it('answers an MCP request without a session cookie or a session record', async () => {
      const { token } = await createUserWithToken();
      const before = await countSessions();

      const res = await post(app, { headers: bearer(token) });

      expect(res.body).toEqual(HANDLED);
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(await countSessions()).toBe(before);
    });

    it('delivers the dotted keys in params._meta to the heavy layer intact', async () => {
      const { token } = await createUserWithToken();
      const body = {
        jsonrpc: '2.0',
        id: 1,
        method: 'server/discover',
        params: { _meta: META },
      };

      const res = await post(app, { headers: bearer(token), body });

      expect(res.body).toEqual(HANDLED);
      const [[handledReq]] = vi.mocked(createdHandler(0).handle).mock.calls;
      expect(handledReq.body).toEqual(body);
    });

    it('falls through to the ordinary routes behind the session while MCP is disabled', async () => {
      await setMcpConfig({ mcpEnabled: false, siteUrl: SITE_URL });
      const { token } = await createUserWithToken();

      const res = await post(app, { headers: bearer(token) });

      expect(res.status).toBe(404);
      expect(res.body).toEqual(FELL_THROUGH);
      expect(String(res.headers['set-cookie'])).toMatch(SESSION_COOKIE);
      expect(createMcpRequestHandlerMock).not.toHaveBeenCalled();
    });
  });
});
