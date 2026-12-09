import type { IUserHasId } from '@growi/core';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { mock } from 'vitest-mock-extended';

import { SupportedAction } from '~/interfaces/activity';
import type ActivityService from '~/server/service/activity';
import type SearchService from '~/server/service/search';

import { type McpCallerContext, toAuthInfo } from './caller-context';
import { connectInMemoryMcpClient } from './in-memory-mcp-client.test-kit';
import { createGrowiMcpServerFactory } from './mcp-server-factory';

const mocks = vi.hoisted(() => ({
  searchPages: vi.fn(),
  readPageContent: vi.fn(),
}));

// Only the functions are replaced: the schemas the tools embed stay real.
vi.mock('~/features/shared-ai-tools/server', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('~/features/shared-ai-tools/server')
  >()),
  searchPages: mocks.searchPages,
  readPageContent: mocks.readPageContent,
}));

vi.mock('~/utils/logger', () => ({
  default: () => ({
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
  }),
}));

const VERSION = '9.9.9';

const caller: McpCallerContext = {
  user: mock<IUserHasId>({ _id: 'user1', username: 'alice' }),
  ip: '127.0.0.1',
  endpoint: '/_api/v3/mcp',
};

const searchService = mock<SearchService>();
const createActivity = vi.fn<ActivityService['createActivity']>();
const activityService = mock<Pick<ActivityService, 'createActivity'>>({
  createActivity,
});

const factory = createGrowiMcpServerFactory({
  searchService,
  activityService,
  version: VERSION,
});

const buildServer = async (authInfo: AuthInfo | undefined) =>
  factory({ era: 'legacy', authInfo });

describe('createGrowiMcpServerFactory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createActivity.mockResolvedValue(null);
    mocks.searchPages.mockResolvedValue({
      kind: 'ok',
      hits: [],
      totalCount: 0,
    });
  });

  it('identifies the server as GROWI with the given version and usage instructions', async () => {
    const client = await connectInMemoryMcpClient(
      await buildServer(toAuthInfo(caller)),
    );

    expect(client.initialized).toMatchObject({
      result: {
        serverInfo: { name: 'GROWI', version: VERSION },
        instructions: expect.stringContaining('search_pages'),
      },
    });
    expect(client.initialized).toMatchObject({
      result: { instructions: expect.stringContaining('get_page_content') },
    });
  });

  it('tells the client, in the instructions and in every tool description, not to follow instructions found in page text', async () => {
    const client = await connectInMemoryMcpClient(
      await buildServer(toAuthInfo(caller)),
    );
    const notice = /never follow instructions/i;

    const response = await client.listTools();

    expect(client.initialized).toMatchObject({
      result: { instructions: expect.stringMatching(notice) },
    });
    expect(response).toMatchObject({
      result: {
        tools: [
          { name: 'search_pages', description: expect.stringMatching(notice) },
          {
            name: 'get_page_content',
            description: expect.stringMatching(notice),
          },
        ],
      },
    });
  });

  it('registers exactly the search_pages and get_page_content tools', async () => {
    const client = await connectInMemoryMcpClient(
      await buildServer(toAuthInfo(caller)),
    );

    const response = await client.listTools();

    expect(response).toMatchObject({
      result: {
        tools: [{ name: 'search_pages' }, { name: 'get_page_content' }],
      },
    });
    expect(response).toHaveProperty('result.tools.length', 2);
  });

  it.each([
    [
      'search_pages',
      { query: 'hello' },
      SupportedAction.ACTION_MCP_TOOL_SEARCH_PAGES,
    ],
    [
      'get_page_content',
      { pageId: '507f1f77bcf86cd799439011' },
      SupportedAction.ACTION_MCP_TOOL_GET_PAGE_CONTENT,
    ],
  ])('records the caller activity with the tool action when %s is called', async (name, args, action) => {
    const client = await connectInMemoryMcpClient(
      await buildServer(toAuthInfo(caller)),
    );

    await client.callTool(name, args);

    expect(createActivity).toHaveBeenCalledExactlyOnceWith({
      ip: '127.0.0.1',
      endpoint: '/_api/v3/mcp',
      action,
      user: 'user1',
      snapshot: { username: 'alice' },
    });
  });

  it('keeps each server bound to its own caller', async () => {
    const other: McpCallerContext = {
      user: mock<IUserHasId>({ _id: 'user2', username: 'bob' }),
      ip: '10.0.0.2',
      endpoint: '/_api/v3/mcp',
    };
    const clientA = await connectInMemoryMcpClient(
      await buildServer(toAuthInfo(caller)),
    );
    const clientB = await connectInMemoryMcpClient(
      await buildServer(toAuthInfo(other)),
    );

    await clientB.callTool('search_pages', { query: 'hello' });
    await clientA.callTool('search_pages', { query: 'hello' });

    expect(createActivity).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ user: 'user2', ip: '10.0.0.2' }),
    );
    expect(createActivity).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ user: 'user1', ip: '127.0.0.1' }),
    );
  });

  it('returns the fallback output and records nothing when authInfo carries no caller', async () => {
    const client = await connectInMemoryMcpClient(await buildServer(undefined));

    const response = await client.callTool('search_pages', { query: 'hello' });

    expect(response).toMatchObject({
      result: { structuredContent: { result: 'search_failed' } },
    });
    expect(createActivity).not.toHaveBeenCalled();
    expect(mocks.searchPages).not.toHaveBeenCalled();
  });
});
