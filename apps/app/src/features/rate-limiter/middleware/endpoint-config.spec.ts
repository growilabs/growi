import { MCP_ENDPOINT_PATH } from '~/features/mcp-server/interfaces/mcp-settings';

// The env is merged when the module is first evaluated.
const importFreshSubject = () => {
  vi.resetModules();
  return import('./endpoint-config');
};

describe('resolveEndpointConfig', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('counts every method at the MCP endpoint, 120 per user and 100 users per IP by default', async () => {
    const { resolveEndpointConfig } = await importFreshSubject();

    expect(resolveEndpointConfig(MCP_ENDPOINT_PATH)).toEqual({
      method: 'ALL',
      maxRequests: 120,
      usersPerIpProspection: 100,
    });
  });

  it('lets an API_RATE_LIMIT_* env entry replace the default for the same endpoint', async () => {
    vi.stubEnv('API_RATE_LIMIT_MCP_TEST_ENDPOINT', MCP_ENDPOINT_PATH);
    vi.stubEnv('API_RATE_LIMIT_MCP_TEST_METHODS', 'POST');
    vi.stubEnv('API_RATE_LIMIT_MCP_TEST_MAX_REQUESTS', '7');
    vi.stubEnv('API_RATE_LIMIT_MCP_TEST_USERS_PER_IP', '3');
    const { resolveEndpointConfig } = await importFreshSubject();

    expect(resolveEndpointConfig(MCP_ENDPOINT_PATH)).toEqual({
      method: 'POST',
      maxRequests: 7,
      usersPerIpProspection: 3,
    });
  });

  it('resolves an endpoint with no entry to undefined', async () => {
    const { resolveEndpointConfig } = await importFreshSubject();

    expect(
      resolveEndpointConfig('/_api/v3/some-endpoint-with-no-entry'),
    ).toBeUndefined();
  });
});
