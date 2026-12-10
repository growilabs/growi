import type { IUserHasId } from '@growi/core';
import { McpServer } from '@modelcontextprotocol/server';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import { SupportedAction } from '~/interfaces/activity';

import type { McpCallerContext } from './caller-context';
import { connectInMemoryMcpClient } from './in-memory-mcp-client.test-kit';
import type {
  AnyMcpToolDeclaration,
  McpToolDeclaration,
  McpToolDeps,
} from './mcp-tools';
import { registerMcpTools } from './register-mcp-tools';

const mocks = vi.hoisted(() => ({
  loggerError: vi.fn(),
  loggerInfo: vi.fn(),
}));

vi.mock('~/utils/logger', () => ({
  default: () => ({
    warn: vi.fn(),
    error: mocks.loggerError,
    debug: vi.fn(),
    info: mocks.loggerInfo,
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
  errorResults: ['failed'],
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
  errorResults: [],
  fallbackOutput: { result: 'pong' },
};

const caller: McpCallerContext = {
  user: mock<IUserHasId>({ _id: 'user1' }),
  ip: '127.0.0.1',
  endpoint: '/_api/v3/mcp',
};

const connect = (
  declarations: readonly AnyMcpToolDeclaration[],
  callerContext: McpCallerContext | null,
  deps: McpToolDeps,
) => {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  registerMcpTools(server, declarations, callerContext, deps);
  return connectInMemoryMcpClient(server);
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

    it('logs who called which tool from where, without the input', async () => {
      const client = await connect(
        [createEchoDeclaration(async () => ({ result: 'ok', echoed: 'x' }))],
        caller,
        deps,
      );

      await client.callTool('echo', { text: 'secret-query' });

      expect(mocks.loggerInfo).toHaveBeenCalledExactlyOnceWith(
        { userId: 'user1', tool: 'echo', ip: '127.0.0.1' },
        expect.any(String),
      );
      expect(JSON.stringify(mocks.loggerInfo.mock.calls)).not.toContain(
        'secret-query',
      );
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

    it('marks a result the declaration lists as an error with isError, keeping the output', async () => {
      const failed: EchoOutput = { result: 'failed', message: 'no luck' };
      const client = await connect(
        [createEchoDeclaration(async () => failed)],
        caller,
        deps,
      );

      const response = await client.callTool('echo', { text: 'hello' });

      expect(response).toMatchObject({
        result: { ...toolResult(failed), isError: true },
      });
    });

    it('marks the fallback output as an error when run throws', async () => {
      const client = await connect(
        [createEchoDeclaration(() => Promise.reject(new Error('boom')))],
        caller,
        deps,
      );

      const response = await client.callTool('echo', { text: 'hello' });

      expect(response).toHaveProperty('result.isError', true);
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
