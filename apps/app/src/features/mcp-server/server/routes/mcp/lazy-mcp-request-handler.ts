import type Crowi from '~/server/crowi';
import loggerFactory from '~/utils/logger';

import type { McpRequestHandler } from './mcp-request-handler';

const logger = loggerFactory(
  'growi:features:mastra:mcp:lazy-mcp-request-handler',
);

// The one piece of process state: the handler (or its in-flight load) held so
// that later requests reuse it.
let retained: Promise<McpRequestHandler> | null = null;

const load = async (crowi: Crowi): Promise<McpRequestHandler> => {
  const { createMcpRequestHandler } = await import('./mcp-request-handler');
  return createMcpRequestHandler(crowi);
};

export const getMcpRequestHandler = (
  crowi: Crowi,
): Promise<McpRequestHandler> => {
  if (retained != null) {
    return retained;
  }

  const loading = load(crowi);
  retained = loading;
  // Only discard our own entry: release() may already have replaced it.
  loading.catch(() => {
    if (retained === loading) {
      retained = null;
    }
  });
  return loading;
};

export const release = (): void => {
  const releasing = retained;
  if (releasing == null) {
    return;
  }
  retained = null;

  // Also covers a load still in flight: the handler it resolves to is closed
  // rather than left behind. A failed load is reported to its own caller.
  releasing
    .then(
      (handler) => handler.close(),
      () => undefined,
    )
    .catch((error: unknown) => {
      logger.warn(
        { err: error },
        'Failed to close the released MCP request handler',
      );
    });
};
