import { completion } from './reply';
import { requestBody, type Wire } from './request';
import { type BedrockConfig, routeFor } from './route';
import { streamChunks } from './stream';

export class BedrockError extends Error {
  readonly status: number;
  constructor(status: number, operation: string) {
    super(`Bedrock ${operation} failed (HTTP ${status})`);
    this.status = status;
  }
}

const start = async (
  config: BedrockConfig,
  input: Wire,
  stream: boolean,
  signal?: AbortSignal,
) => {
  const route = routeFor(config, stream);
  const { url, api } = route;
  const body = JSON.stringify(requestBody(route, { ...input, stream }));
  let headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (stream)
    headers.Accept =
      api === 'invoke' || api === 'converse'
        ? 'application/vnd.amazon.eventstream'
        : 'text/event-stream';
  if (api === 'messages') headers['anthropic-version'] = '2023-06-01';
  if (config.auth.type === 'key') {
    if (api === 'messages') headers['x-api-key'] = config.auth.key;
    else headers.Authorization = `Bearer ${config.auth.key}`;
  } else {
    const { signRequest } = await import('./sign');
    headers = await signRequest(config.region, route, headers, body);
  }
  // Only sign the final bytes and URL. Never forward SDK headers or follow redirects.
  const response = await fetch(url.href, {
    method: 'POST',
    headers,
    body,
    signal,
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new BedrockError(response.status, api);
  }
  return { response, route };
};

export const bedrockChat = async (
  config: BedrockConfig,
  input: Wire,
  signal?: AbortSignal,
) => {
  const { response, route } = await start(config, input, false, signal);
  return completion(route, (await response.json()) as Wire);
};

export async function* bedrockStream(
  config: BedrockConfig,
  input: Wire,
  signal?: AbortSignal,
) {
  const { response, route } = await start(config, input, true, signal);
  if (!response.body) throw new Error('Empty Bedrock response');
  yield* streamChunks(route, response.body.getReader());
}
