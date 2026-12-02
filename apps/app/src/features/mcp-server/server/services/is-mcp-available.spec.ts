import { isMcpAvailable } from './is-mcp-available';

const { getConfig } = vi.hoisted(() => ({ getConfig: vi.fn() }));

vi.mock('~/server/service/config-manager', () => ({
  configManager: { getConfig },
}));

const configure = (opts: { enabled: boolean; siteUrl?: string }): void => {
  getConfig.mockImplementation((key: string) => {
    if (key === 'app:mcpEnabled') return opts.enabled;
    if (key === 'app:siteUrl') return opts.siteUrl;
    return undefined;
  });
};

describe('isMcpAvailable', () => {
  beforeEach(() => {
    getConfig.mockReset();
  });

  it('is true when enabled and the site URL is set', () => {
    configure({ enabled: true, siteUrl: 'https://wiki.example.com' });
    expect(isMcpAvailable()).toBe(true);
  });

  it('is false when enabled but the site URL is unset', () => {
    configure({ enabled: true, siteUrl: undefined });
    expect(isMcpAvailable()).toBe(false);
  });

  it('is false when enabled but the site URL is empty', () => {
    configure({ enabled: true, siteUrl: '' });
    expect(isMcpAvailable()).toBe(false);
  });

  it('is false when disabled even though the site URL is set', () => {
    configure({ enabled: false, siteUrl: 'https://wiki.example.com' });
    expect(isMcpAvailable()).toBe(false);
  });

  it('is false when disabled and the site URL is unset', () => {
    configure({ enabled: false, siteUrl: undefined });
    expect(isMcpAvailable()).toBe(false);
  });
});
