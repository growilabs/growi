import {
  InMemoryTransport,
  isJSONRPCResponse,
  type JSONRPCResponse,
  LATEST_PROTOCOL_VERSION,
  type McpServerFactory,
} from '@modelcontextprotocol/server';

// Drives a real McpServer through the JSON-RPC wire, so the SDK's output
// validation and error wrapping are part of what a test observes.
export const connectInMemoryMcpClient = async (
  server: Awaited<ReturnType<McpServerFactory>>,
) => {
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
