import type { IUserHasId } from '@growi/core';
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  SERVER_INFO_META_KEY,
} from '@modelcontextprotocol/server';
import express from 'express';
import request, { type Response } from 'supertest';
import { mock } from 'vitest-mock-extended';

import { SupportedAction } from '~/interfaces/activity';
import type Crowi from '~/server/crowi';
import type ActivityService from '~/server/service/activity';
import type SearchService from '~/server/service/search';

import type { McpCallerContext } from '../../services/caller-context';
import {
  createMcpRequestHandler,
  type McpRequestHandler,
} from './mcp-request-handler';

const LEGACY_VERSION = '2025-11-25';
const MODERN_VERSION = '2026-07-28';
const ACCEPT = 'application/json, text/event-stream';

const caller: McpCallerContext = {
  user: mock<IUserHasId>({ _id: 'user1', username: 'alice' }),
  ip: '127.0.0.1',
  endpoint: '/_api/v3/mcp',
};

type JsonRpcResponse = {
  readonly id: number | string | null;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code: number; readonly message: string };
};

type JsonRpcMessage = JsonRpcResponse & {
  readonly method?: string;
  readonly params?: Record<string, unknown>;
};

const readSseMessages = (text: string): JsonRpcMessage[] =>
  text
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line.length > 6)
    .map((line) => JSON.parse(line.slice('data: '.length)));

// 2025-era answers come as an SSE stream; the 2026-07-28 answers as JSON.
const readJsonRpc = (res: Response): JsonRpcResponse => {
  const { text } = res;
  if (!res.headers['content-type']?.startsWith('text/event-stream')) {
    return JSON.parse(text);
  }
  const [first] = readSseMessages(text);
  if (first == null) {
    expect.unreachable(`no data event in the SSE body: ${text}`);
  }
  return first;
};

const INTERNAL_ERROR = { code: -32603, message: 'Internal server error' };

const createActivity = vi.fn<ActivityService['createActivity']>();

const buildHandler = (): McpRequestHandler =>
  createMcpRequestHandler(
    mock<Crowi>({
      // search_pages answers search_unavailable without Elasticsearch
      searchService: mock<SearchService>({ isElasticsearchEnabled: false }),
      activityService: { createActivity },
      version: '9.9.9',
    }),
  );

const mountApp = (handler: McpRequestHandler): express.Express => {
  const app = express();
  app.use(express.json());
  app.all('/mcp', (req, res) => handler.handle(req, res, caller));
  return app;
};

const postLegacyTo = (app: express.Express, body: Record<string, unknown>) =>
  request(app)
    .post('/mcp')
    .set('Accept', ACCEPT)
    .set('MCP-Protocol-Version', LEGACY_VERSION)
    .buffer(true)
    .send({ jsonrpc: '2.0', ...body });

const postModernTo = (
  app: express.Express,
  body: {
    readonly id: number;
    readonly method: string;
    readonly params?: Record<string, unknown>;
  },
) =>
  request(app)
    .post('/mcp')
    .set('Accept', ACCEPT)
    .set('MCP-Protocol-Version', MODERN_VERSION)
    .set('Mcp-Method', body.method)
    .buffer(true)
    .send({
      jsonrpc: '2.0',
      ...body,
      params: {
        ...body.params,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: MODERN_VERSION,
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    });

// Bounds the wait for a stream that would otherwise stay open; the deadline
// aborts the request, which also tears the SDK's subscription down.
const LISTEN_DEADLINE_MS = 2_000;

describe('createMcpRequestHandler (real MCP SDK)', () => {
  let handler: McpRequestHandler;
  let app: express.Express;

  beforeAll(() => {
    handler = buildHandler();
    app = mountApp(handler);
  });

  afterAll(async () => {
    await handler.close();
  });

  beforeEach(() => {
    createActivity.mockReset();
  });

  const postLegacy = (body: Record<string, unknown>) => postLegacyTo(app, body);

  describe('a 2025-era initialize', () => {
    const initializeBody = (protocolVersion: string) => ({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      },
    });

    it.each([
      ['2025-03-26', '2025-03-26'],
      ['2025-06-18', '2025-06-18'],
      ['2025-11-25', '2025-11-25'],
    ])('answers with MCP-Protocol-Version %s negotiated as %s', async (headerVersion, negotiated) => {
      const res = await request(app)
        .post('/mcp')
        .set('Accept', ACCEPT)
        .set('MCP-Protocol-Version', headerVersion)
        .buffer(true)
        .send(initializeBody(headerVersion));

      expect(res.status).toBe(200);
      const message = readJsonRpc(res);
      expect(message.id).toBe(1);
      expect(message.result).toMatchObject({
        protocolVersion: negotiated,
        serverInfo: { name: 'GROWI', version: '9.9.9' },
      });
      expect(createActivity).not.toHaveBeenCalled();
    });

    it('answers without an MCP-Protocol-Version header, negotiating the version in the body', async () => {
      const res = await request(app)
        .post('/mcp')
        .set('Accept', ACCEPT)
        .buffer(true)
        .send(initializeBody(LEGACY_VERSION));

      expect(res.status).toBe(200);
      const message = readJsonRpc(res);
      expect(message.id).toBe(1);
      expect(message.result).toMatchObject({
        protocolVersion: LEGACY_VERSION,
        serverInfo: { name: 'GROWI', version: '9.9.9' },
      });
      expect(createActivity).not.toHaveBeenCalled();
    });
  });

  it('answers a 2026-07-28 server/discover', async () => {
    const res = await postModernTo(app, { id: 2, method: 'server/discover' });

    expect(res.status).toBe(200);
    const message = readJsonRpc(res);
    expect(message.id).toBe(2);
    expect(message.error).toBeUndefined();
    expect(message.result).toMatchObject({
      supportedVersions: expect.arrayContaining([MODERN_VERSION]),
      _meta: { [SERVER_INFO_META_KEY]: { name: 'GROWI' } },
    });
  });

  it('answers a tools/call that no initialize preceded', async () => {
    const res = await postLegacy({
      id: 3,
      method: 'tools/call',
      params: { name: 'search_pages', arguments: { query: 'growi' } },
    });

    expect(res.status).toBe(200);
    const message = readJsonRpc(res);
    expect(message.id).toBe(3);
    expect(message.result).toMatchObject({
      structuredContent: { result: 'search_unavailable' },
      isError: true,
    });
  });

  it.each([
    ['has neither pageId nor pagePath', {}],
    ['has a pageId that is not an ObjectId', { pageId: 'not-an-object-id' }],
  ])('answers an input error to a get_page_content call that %s', async (_label, args) => {
    const res = await postLegacy({
      id: 7,
      method: 'tools/call',
      params: { name: 'get_page_content', arguments: args },
    });

    expect(res.status).toBe(200);
    expect(readJsonRpc(res).result).toMatchObject({ isError: true });
    expect(createActivity).not.toHaveBeenCalled();
  });

  it('lists the two tools with their read-only annotations', async () => {
    const res = await postLegacy({ id: 4, method: 'tools/list' });

    expect(res.status).toBe(200);
    const tools = readJsonRpc(res).result?.tools;
    expect(tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'search_pages',
          annotations: expect.objectContaining({ readOnlyHint: true }),
        }),
        expect.objectContaining({
          name: 'get_page_content',
          annotations: expect.objectContaining({ readOnlyHint: true }),
        }),
      ]),
    );
    expect(tools).toHaveLength(2);
  });

  it('advertises the tools without list-change notifications on initialize', async () => {
    const res = await request(app)
      .post('/mcp')
      .set('Accept', ACCEPT)
      .buffer(true)
      .send({
        jsonrpc: '2.0',
        id: 10,
        method: 'initialize',
        params: {
          protocolVersion: LEGACY_VERSION,
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
      });

    expect(readJsonRpc(res).result).toHaveProperty(
      'capabilities.tools.listChanged',
      false,
    );
  });

  it('advertises the tools without list-change notifications on server/discover', async () => {
    const res = await postModernTo(app, { id: 11, method: 'server/discover' });

    expect(readJsonRpc(res).result).toHaveProperty(
      'capabilities.tools.listChanged',
      false,
    );
  });

  it('completes a 2026-07-28 subscriptions/listen at once instead of holding the stream open', async () => {
    const res = await postModernTo(app, {
      id: 12,
      method: 'subscriptions/listen',
      params: {
        notifications: {
          toolsListChanged: true,
          promptsListChanged: true,
          resourcesListChanged: true,
          resourceSubscriptions: ['growi://page/1'],
        },
      },
    }).timeout({ deadline: LISTEN_DEADLINE_MS });

    expect(res.status).toBe(200);
    expect(readSseMessages(res.text)).toEqual([
      expect.objectContaining({
        method: 'notifications/subscriptions/acknowledged',
        params: expect.objectContaining({ notifications: {} }),
      }),
      expect.objectContaining({
        id: 12,
        result: expect.objectContaining({ resultType: 'complete' }),
      }),
    ]);
  });

  it('answers GET with 405', async () => {
    const res = await request(app).get('/mcp').set('Accept', ACCEPT);

    expect(res.status).toBe(405);
  });

  it('answers DELETE with 405', async () => {
    const res = await request(app).delete('/mcp').set('Accept', ACCEPT);

    expect(res.status).toBe(405);
  });

  it('records exactly one Activity with the tool action for a tools/call', async () => {
    await postLegacy({
      id: 5,
      method: 'tools/call',
      params: { name: 'search_pages', arguments: { query: 'growi' } },
    });

    expect(createActivity).toHaveBeenCalledTimes(1);
    expect(createActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: SupportedAction.ACTION_MCP_TOOL_SEARCH_PAGES,
        user: caller.user._id,
      }),
    );
  });

  it('records no Activity for a tools/list', async () => {
    await postLegacy({ id: 6, method: 'tools/list' });

    expect(createActivity).not.toHaveBeenCalled();
  });
});

describe('createMcpRequestHandler close()', () => {
  it('stops serving: a request after close() gets the fixed 500', async () => {
    const handler = buildHandler();
    const app = mountApp(handler);

    await handler.close();
    const res = await postLegacyTo(app, { id: 7, method: 'tools/list' });

    expect(res.status).toBe(500);
    expect(readJsonRpc(res).error).toEqual(INTERNAL_ERROR);
  });
});

describe('createMcpRequestHandler when the server factory throws', () => {
  const FAILURE_TEXT = 'factory-failure-must-not-leak';

  afterEach(() => {
    vi.doUnmock('../../services/mcp-server-factory');
    vi.resetModules();
  });

  it('answers the fixed 500 without the thrown text', async () => {
    vi.resetModules();
    vi.doMock('../../services/mcp-server-factory', () => ({
      createGrowiMcpServerFactory: () => () => {
        throw new Error(FAILURE_TEXT);
      },
    }));
    const { createMcpRequestHandler: createWithThrowingFactory } = await import(
      './mcp-request-handler'
    );
    const handler = createWithThrowingFactory(mock<Crowi>());
    const app = mountApp(handler);

    const res = await postLegacyTo(app, { id: 8, method: 'tools/list' });
    await handler.close();

    expect(res.status).toBe(500);
    expect(readJsonRpc(res).error).toEqual(INTERNAL_ERROR);
    expect(res.text).not.toContain(FAILURE_TEXT);
  });
});
