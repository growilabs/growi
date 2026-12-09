/** biome-ignore-all lint/performance/noAwaitInLoops: requests are counted one after another */

import { faker } from '@faker-js/faker';

import { MCP_ENDPOINT_PATH } from '~/features/mcp-server/interfaces/mcp-settings';

// Smaller than the default entry for the endpoint, so a pass proves the env
// override took effect rather than the default limit.
const MAX_REQUESTS = 3;
const USERS_PER_IP = 2;

// The env is read when the module is first evaluated, and RateLimiterMongo
// must be created after the DB connection, so the subject is imported lazily.
// Issue: https://github.com/animir/node-rate-limiter-flexible/issues/216
const importSubject = () => import('./consume-endpoint-points');

describe('createEndpointLimiter', () => {
  beforeAll(() => {
    vi.stubEnv('API_RATE_LIMIT_MCP_TEST_ENDPOINT', MCP_ENDPOINT_PATH);
    vi.stubEnv('API_RATE_LIMIT_MCP_TEST_METHODS', 'ALL');
    vi.stubEnv('API_RATE_LIMIT_MCP_TEST_MAX_REQUESTS', String(MAX_REQUESTS));
    vi.stubEnv('API_RATE_LIMIT_MCP_TEST_USERS_PER_IP', String(USERS_PER_IP));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    'POST',
    'GET',
  ])('rejects a user over the env-configured limit for %s while another user still passes', async (method) => {
    const { createEndpointLimiter } = await importSubject();
    const { consumeUserPoints } = createEndpointLimiter({
      endpoint: MCP_ENDPOINT_PATH,
      method,
    });
    const overLimitUserId = faker.database.mongodbObjectId();
    const otherUserId = faker.database.mongodbObjectId();

    for (let i = 0; i < MAX_REQUESTS; i++) {
      await expect(consumeUserPoints(overLimitUserId)).resolves.toBeUndefined();
    }

    await expect(consumeUserPoints(overLimitUserId)).rejects.toMatchObject({
      remainingPoints: 0,
    });
    await expect(consumeUserPoints(otherUserId)).resolves.toBeUndefined();
  });

  it('counts differently written paths of one endpoint against the same limit', async () => {
    const { createEndpointLimiter } = await importSubject();
    const userId = faker.database.mongodbObjectId();
    const limiterFor = (endpoint: string) =>
      createEndpointLimiter({ endpoint, method: 'PUT' });

    for (let i = 0; i < MAX_REQUESTS; i++) {
      await limiterFor(MCP_ENDPOINT_PATH).consumeUserPoints(userId);
    }

    expect(limiterFor(`${MCP_ENDPOINT_PATH.toUpperCase()}/`).endpoint).toBe(
      MCP_ENDPOINT_PATH,
    );
    await expect(
      limiterFor(`${MCP_ENDPOINT_PATH.toUpperCase()}/`).consumeUserPoints(
        userId,
      ),
    ).rejects.toMatchObject({ remainingPoints: 0 });
  });

  it('rejects an IP over maxRequests x usersPerIpProspection while another IP still passes', async () => {
    const { createEndpointLimiter } = await importSubject();
    const { consumeIpPoints } = createEndpointLimiter({
      endpoint: MCP_ENDPOINT_PATH,
      method: 'POST',
    });
    const overLimitIp = faker.internet.ipv4();
    const otherIp = faker.internet.ipv6();

    for (let i = 0; i < MAX_REQUESTS * USERS_PER_IP; i++) {
      await expect(consumeIpPoints(overLimitIp)).resolves.toBeUndefined();
    }

    await expect(consumeIpPoints(overLimitIp)).rejects.toMatchObject({
      remainingPoints: 0,
    });
    await expect(consumeIpPoints(otherIp)).resolves.toBeUndefined();
  });
  it('reports the IP limit as reached only once it is used up, without counting the check', async () => {
    const { createEndpointLimiter } = await importSubject();
    const { consumeIpPoints, isIpLimitReached } = createEndpointLimiter({
      endpoint: MCP_ENDPOINT_PATH,
      method: 'ALL',
    });
    const ip = faker.internet.ipv4();

    for (let i = 0; i < MAX_REQUESTS * USERS_PER_IP; i++) {
      await expect(isIpLimitReached(ip)).resolves.toBe(false);
      await consumeIpPoints(ip);
    }

    await expect(isIpLimitReached(ip)).resolves.toBe(true);
  });
});
