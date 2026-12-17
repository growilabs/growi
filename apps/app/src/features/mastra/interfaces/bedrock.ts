import { MAX_MODEL_KEY_LENGTH } from './model-key';

export interface BedrockSettings {
  readonly region?: string;
  readonly useIam?: boolean;
}

export const isBedrockRegion = (region: unknown): region is string =>
  typeof region === 'string' && /^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(region);

const operations = {
  runtime: ['invoke', 'converse', 'chat', 'responses', 'messages'],
  mantle: ['chat', 'responses', 'messages'],
} as const;

// An operation is part of the allowed model's identity. Never infer it from
// the vendor or let a request's provider options replace the admin's route.
export const parseBedrockModelId = (value: string) => {
  if (
    value.length + 'bedrock/'.length > MAX_MODEL_KEY_LENGTH ||
    /\s/.test(value)
  )
    return null;
  const [service, name, ...rest] = value.split('/');
  if (service !== 'runtime' && service !== 'mantle') return null;
  const api = operations[service].find((candidate) => candidate === name);
  const model = rest.join('/');
  if (!api || !model || model === '.' || model === '..') return null;
  if (
    api === 'invoke' &&
    !model.includes('anthropic.') &&
    !model.includes('amazon.nova-') &&
    !model.startsWith('arn:')
  )
    return null;
  return { service, api, model } as const;
};
