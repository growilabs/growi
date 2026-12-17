import {
  createOpenAICompatible,
  type OpenAICompatibleProvider,
} from '@ai-sdk/openai-compatible';

import { BedrockError } from './client';
import type { Wire } from './request';
import { type BedrockConfig, origin } from './route';
import { bedrockResponse } from './transport';

export type BedrockModel = ReturnType<OpenAICompatibleProvider['chatModel']>;

export const createModel = (
  modelId: string,
  config: BedrockConfig,
): BedrockModel => {
  const provider = createOpenAICompatible({
    name: 'bedrock',
    baseURL: origin(config),
    includeUsage: true,
    fetch: async (resource: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(resource, init);
      const input = (await request.json()) as Wire;
      try {
        return await bedrockResponse(
          config,
          input,
          init?.signal ?? request.signal,
        );
      } catch (error) {
        if (!(error instanceof BedrockError)) throw error;
        return Response.json(
          { error: { message: error.message } },
          { status: error.status },
        );
      }
    },
  });
  return provider.chatModel(modelId);
};
