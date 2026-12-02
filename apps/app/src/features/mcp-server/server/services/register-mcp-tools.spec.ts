import type { IUserHasId } from '@growi/core';
import {
  InMemoryTransport,
  isJSONRPCResponse,
  type JSONRPCResponse,
  LATEST_PROTOCOL_VERSION,
  McpServer,
} from '@modelcontextprotocol/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import { SupportedAction } from '~/interfaces/activity';

import type { McpCallerContext } from './caller-context';
import type {
  AnyMcpToolDeclaration,
  McpToolDeclaration,
  McpToolDeps,
} from './mcp-tools';
import { registerMcpTools } from './register-mcp-tools';

const mocks = vi.hoisted(() => ({
  loggerError: vi.fn(),
}));

vi.mock('~/utils/logger', () => ({
  default: () => ({
    warn: vi.fn(),
    error: mocks.loggerError,
    debug: vi.fn(),
    info: vi.fn(),
  }),
}));

const echoInputSchema = z.object({ text: z.string() });
const echoOutputSchema = z.discriminatedUnion('result', [
  z.object({ result: z.literal('ok'), echoed: z.string() }),
  z.object({ result: z.literal('failed'), message: z.string() }),
]);
type EchoInput = z.infer<typeof echoInputSchema>;
type EchoOutput = z.infer<typeof echoOutputSchema>;

const echoFallbackOutput: EchoOutput = {
  result: 'failed',
  message: 'The echo could not be completed.',
};

const createEchoDeclaration = (
  run: McpToolDeclaration<EchoInput, EchoOutput>['run'],
): McpToolDeclaration<EchoInput, EchoOutput> => ({
  name: 'echo',
  title: 'Echo text',
  description: 'Returns the given text.',
  action: SupportedAction.ACTION_MCP_TOOL_SEARCH_PAGES,
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: echoInputSchema,
  outputSchema: echoOutputSchema,
  run,
  fallbackOutput: echoFallbackOutput,
});

const pingDeclaration: McpToolDeclaration<
  Record<string, never>,
  { result: 'pong' }
> = {
  name: 'ping',
  title: 'Ping',
  description: 'Answers pong.',
  action: SupportedAction.ACTION_MCP_TOOL_GET_PAGE_CONTENT,
  annotations: { readOnlyHint: true, idempotentHint: true },
  inputSchema: z.object({}),
  outputSchema: z.object({ result: z.literal('pong') }),
  run: async () => ({ result: 'pong' }),
  fallbackOutput: { result: 'pong' },
};

const caller: McpCallerContext = {
  user: mock<IUserHasId>({ _id: 'user1' }),
  ip: '127.0.0.1',
  endpoint: '/_api/v3/mcp',
};

// Drives a real McpServer through the JSON-RPC wire, so the SDK's output
// validation and error wrapping are part of what is observed.
const connect = async (
  declarations: readonly AnyMcpToolDeclaration[],
  callerContext: McpCallerContext | null,
  deps: McpToolDeps,
) => {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  registerMcpTools(server, declarations, callerContext, deps);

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

  await request('initialize', {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'test-client', version: '0.0.0' },
  });
  await clientTransport.send({
    jsonrpc: '2.0',
    method: 'notifications/initialized',
  });

  return {
    callTool: (name: string, args: Record<string, unknown>) =>
      request('tools/call', { name, arguments: args }),
    listTools: () => request('tools/list', {}),
  };
};

const toolResult = (output: unknown) => ({
  content: [{ type: 'text', text: JSON.stringify(output) }],
  structuredContent: output,
});

describe('registerMcpTools', () => {
  const recordActivity = vi.fn<McpToolDeps['recordActivity']>();
  const deps = mock<McpToolDeps>({ recordActivity });

  beforeEach(() => {
    vi.clearAllMocks();
    recordActivity.mockResolvedValue(undefined);
  });

  describe('tools/call', () => {
    it('returns the output both as structuredContent and as JSON text content', async () => {
      const declaration = createEchoDeclaration(async (_caller, input) => ({
        result: 'ok',
        echoed: input.text,
      }));
      const client = await connect([declaration], caller, deps);

      const response = await client.callTool('echo', { text: 'hello' });

      expect(response).toMatchObject({
        result: toolResult({ result: 'ok', echoed: 'hello' }),
      });
      expect(response).not.toHaveProperty('result.isError', true);
    });

    it('passes the caller, the validated input and the deps to run', async () => {
      const run = vi.fn<McpToolDeclaration<EchoInput, EchoOutput>['run']>(
        async () => ({ result: 'ok', echoed: 'x' }),
      );
      const client = await connect([createEchoDeclaration(run)], caller, deps);

      await client.callTool('echo', { text: 'hello' });

      expect(run).toHaveBeenCalledWith(caller, { text: 'hello' }, deps);
    });

    it("records the declaration's activity before running it", async () => {
      const events: string[] = [];
      // Settles on a later macrotask, so a run that does not wait for the
      // recording would be observed first.
      recordActivity.mockImplementation(async (recordedCaller, action) => {
        await new Promise((resolve) => setImmediate(resolve));
        events.push(`record:${action}:${recordedCaller.endpoint}`);
      });
      const declaration = createEchoDeclaration(() => {
        events.push('run');
        return Promise.resolve({ result: 'ok', echoed: 'x' });
      });
      const client = await connect([declaration], caller, deps);

      await client.callTool('echo', { text: 'hello' });

      expect(events).toEqual([
        `record:${SupportedAction.ACTION_MCP_TOOL_SEARCH_PAGES}:/_api/v3/mcp`,
        'run',
      ]);
    });

    it('still runs the tool and returns its output when recording the activity fails', async () => {
      recordActivity.mockRejectedValue(new Error('activity store down'));
      const declaration = createEchoDeclaration(async (_caller, input) => ({
        result: 'ok',
        echoed: input.text,
      }));
      const client = await connect([declaration], caller, deps);

      const response = await client.callTool('echo', { text: 'hello' });

      expect(response).toMatchObject({
        result: toolResult({ result: 'ok', echoed: 'hello' }),
      });
    });

    it('returns the fallback output without the exception message when run throws', async () => {
      const secret = 'E11000 duplicate key secret-internal-detail';
      const declaration = createEchoDeclaration(() =>
        Promise.reject(new Error(secret)),
      );
      const client = await connect([declaration], caller, deps);

      const response = await client.callTool('echo', { text: 'hello' });

      expect(response).toMatchObject({
        result: toolResult(echoFallbackOutput),
      });
      expect(JSON.stringify(response)).not.toContain(secret);
      expect(mocks.loggerError).toHaveBeenCalled();
    });

    it('returns the fallback output and neither records nor runs when there is no caller', async () => {
      const run = vi.fn<McpToolDeclaration<EchoInput, EchoOutput>['run']>();
      const client = await connect([createEchoDeclaration(run)], null, deps);

      const response = await client.callTool('echo', { text: 'hello' });

      expect(response).toMatchObject({
        result: toolResult(echoFallbackOutput),
      });
      expect(recordActivity).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    });

    it("dispatches to the called declaration's own run and action", async () => {
      const echo = createEchoDeclaration(async () => ({
        result: 'ok',
        echoed: 'x',
      }));
      const client = await connect([echo, pingDeclaration], caller, deps);

      const response = await client.callTool('ping', {});

      expect(response).toMatchObject({
        result: toolResult({ result: 'pong' }),
      });
      expect(recordActivity).toHaveBeenCalledExactlyOnceWith(
        caller,
        SupportedAction.ACTION_MCP_TOOL_GET_PAGE_CONTENT,
      );
    });
  });

  describe('tools/list', () => {
    it("lists each declaration's name, title, description and annotations", async () => {
      const echo = createEchoDeclaration(async () => echoFallbackOutput);
      const client = await connect([echo, pingDeclaration], caller, deps);

      const response = await client.listTools();

      expect(response).toMatchObject({
        result: {
          tools: [
            {
              name: 'echo',
              title: 'Echo text',
              description: 'Returns the given text.',
              annotations: { readOnlyHint: true, openWorldHint: false },
            },
            {
              name: 'ping',
              title: 'Ping',
              description: 'Answers pong.',
              annotations: { readOnlyHint: true, idempotentHint: true },
            },
          ],
        },
      });
    });

    it('does not record any activity', async () => {
      const echo = createEchoDeclaration(async () => echoFallbackOutput);
      const client = await connect([echo], caller, deps);

      await client.listTools();

      expect(recordActivity).not.toHaveBeenCalled();
    });
  });
});
