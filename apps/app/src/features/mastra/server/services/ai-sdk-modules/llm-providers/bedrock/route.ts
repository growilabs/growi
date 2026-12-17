import type { parseBedrockModelId } from '~/features/mastra/interfaces/bedrock';

type Selection = NonNullable<ReturnType<typeof parseBedrockModelId>>;
export type BedrockAuth = { type: 'key'; key: string } | { type: 'iam' };
export type BedrockConfig = Selection & { region: string; auth: BedrockAuth };
export type Route = {
  api: Selection['api'];
  model: string;
  nova: boolean;
  runtime: boolean;
  url: URL;
};

export const origin = (config: BedrockConfig) =>
  config.service === 'runtime'
    ? `https://bedrock-runtime.${config.region}.amazonaws.com`
    : `https://bedrock-mantle.${config.region}.api.aws`;

export const routeFor = (config: BedrockConfig, stream: boolean): Route => {
  const { api, model } = config;
  const runtime = config.service === 'runtime';
  const nova = api === 'invoke' && model.includes('amazon.nova-');
  let path: string;
  if (api === 'invoke' || api === 'converse') {
    const action = stream
      ? api === 'invoke'
        ? 'invoke-with-response-stream'
        : 'converse-stream'
      : api;
    path = `/model/${encodeURIComponent(model)}/${action}`;
  } else if (api === 'messages') {
    path = '/anthropic/v1/messages';
  } else {
    const hostedGpt = /^openai\.gpt-(?:[56](?:[.-]|$)|daybreak-)/.test(model);
    path =
      (runtime || hostedGpt ? '/openai/v1/' : '/v1/') +
      (api === 'responses' ? 'responses' : 'chat/completions');
  }
  return { api, model, nova, runtime, url: new URL(origin(config) + path) };
};
