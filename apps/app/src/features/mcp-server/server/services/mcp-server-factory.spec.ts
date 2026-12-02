import type { IUserHasId } from '@growi/core';
import {
  type AuthInfo,
  InMemoryTransport,
  isJSONRPCResponse,
  type JSONRPCResponse,
  LATEST_PROTOCOL_VERSION,
  type McpServerFactory,
} from '@modelcontextprotocol/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import { SupportedAction } from '~/interfaces/activity';
import type ActivityService from '~/server/service/activity';
import type SearchService from '~/server/service/search';

import { type McpCallerContext, toAuthInfo } from './caller-context';
import { createGrowiMcpServerFactory } from './mcp-server-factory';

const mocks = vi.hoisted(() => ({
  searchPages: vi.fn(),
  readPageContent: vi.fn(),
}));

// The real barrel loads Mongoose models, so it is replaced wholesale.
vi.mock(
  '~/features/mastra/server/services/mastra-modules/tools/shared',
  () => ({
    searchPages: mocks.searchPages,
    searchPagesInputSchema: z.object({ query: z.string().min(1) }),
    readPageContent: mocks.readPageContent,
    readPageContentInputSchema: z.object({ pageId: z.string().optional() }),
  }),
);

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

const connect = async (server: Awaited<ReturnType<McpServerFactory>>) => {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const pending = new Map<number, (response: JSONRPCResponse) => void>();
  clientTransport.onmessage = (message) => {
    if (isJSONRPCResponse(message) && typeof message.id === 'number') {
      pending.get(message.id)?.(message);
    }
  };
  await server.connect(serverTransport);

  let nextId = 0;
  const request = (
    method: string,
    params: Record<string, unknown>,
  ): Promise<JSONRPCResponse> => {
    nextId += 1;
    const id = nextId;
    const response = new Promise<JSONRPCResponse>((resolve) => {
      pending.set(id, resolve);
    });
    void clientTransport.send({ jsonrpc: '2.0', id, method, params });
    return response;
  };

  const initialized = await request('initialize', {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'test-client', version: '0.0.0' },
  });
  await clientTransport.send({
    jsonrpc: '2.0',
    method: 'notifications/initialized',
  });

  return {
    initialized,
    listTools: () => request('tools/list', {}),
    callTool: (name: string, args: Record<string, unknown>) =>
      request('tools/call', { name, arguments: args }),
  };
};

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
    const client = await connect(await buildServer(toAuthInfo(caller)));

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

  it('registers exactly the search_pages and get_page_content tools', async () => {
    const client = await connect(await buildServer(toAuthInfo(caller)));

    const response = await client.listTools();

    expect(response).toMatchObject({
      result: {
        tools: [{ name: 'search_pages' }, { name: 'get_page_content' }],
      },
    });
    expect(response).toHaveProperty('result.tools.length', 2);
  });

  it('builds a distinct server for every call', async () => {
    const first = await buildServer(toAuthInfo(caller));
    const second = await buildServer(toAuthInfo(caller));

    expect(first).not.toBe(second);
  });

  it('records the caller activity when a tool is called', async () => {
    const client = await connect(await buildServer(toAuthInfo(caller)));

    await client.callTool('search_pages', { query: 'hello' });

    expect(createActivity).toHaveBeenCalledExactlyOnceWith({
      ip: '127.0.0.1',
      endpoint: '/_api/v3/mcp',
      action: SupportedAction.ACTION_MCP_TOOL_SEARCH_PAGES,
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
    const clientA = await connect(await buildServer(toAuthInfo(caller)));
    const clientB = await connect(await buildServer(toAuthInfo(other)));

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
    const client = await connect(await buildServer(undefined));

    const response = await client.callTool('search_pages', { query: 'hello' });

    expect(response).toMatchObject({
      result: { structuredContent: { result: 'search_failed' } },
    });
    expect(createActivity).not.toHaveBeenCalled();
    expect(mocks.searchPages).not.toHaveBeenCalled();
  });
});
