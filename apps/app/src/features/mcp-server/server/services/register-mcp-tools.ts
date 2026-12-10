import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';

import loggerFactory from '~/utils/logger';

import type { McpCallerContext } from './caller-context';
import type { AnyMcpToolDeclaration, McpToolDeps } from './mcp-tools';

const logger = loggerFactory('growi:features:mcp-server:register-mcp-tools');

const toToolResult = (
  output: { readonly result: string },
  errorResults: readonly string[],
): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(output) }],
  structuredContent: output,
  ...(errorResults.includes(output.result) ? { isError: true } : {}),
});

export const registerMcpTools = (
  server: McpServer,
  declarations: readonly AnyMcpToolDeclaration[],
  caller: McpCallerContext | null,
  deps: McpToolDeps,
): void => {
  for (const declaration of declarations) {
    server.registerTool(
      declaration.name,
      {
        title: declaration.title,
        description: declaration.description,
        inputSchema: declaration.inputSchema,
        outputSchema: declaration.outputSchema,
        annotations: declaration.annotations,
      },
      async (input) => {
        if (caller == null) {
          return toToolResult(
            declaration.fallbackOutput,
            declaration.errorResults,
          );
        }

        // The only default trace of a call: the access logger does not see
        // this route, and the Activity is opt-in. Never the input or token.
        logger.info(
          {
            userId: String(caller.user._id),
            tool: declaration.name,
            ip: caller.ip,
          },
          'Called an MCP tool',
        );

        try {
          await deps.recordActivity(caller, declaration.action);
        } catch (err) {
          logger.error(err);
        }

        try {
          return toToolResult(
            await declaration.run(caller, input, deps),
            declaration.errorResults,
          );
        } catch (err) {
          // The SDK would otherwise put err.message into the tool result.
          logger.error(err);
          return toToolResult(
            declaration.fallbackOutput,
            declaration.errorResults,
          );
        }
      },
    );
  }
};
