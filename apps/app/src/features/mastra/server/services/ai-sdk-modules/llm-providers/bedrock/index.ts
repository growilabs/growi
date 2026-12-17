import {
  isBedrockRegion,
  parseBedrockModelId,
} from '~/features/mastra/interfaces/bedrock';

import { getApiKey, getProviderSettings } from '../config';
import type { BedrockModel } from './model';
import type { BedrockAuth } from './route';

const resolveAuth = (useIam: boolean): BedrockAuth => {
  if (useIam) return { type: 'iam' };
  const key = getApiKey('bedrock');
  if (!key)
    throw new Error(
      'Amazon Bedrock requires an API key or explicit IAM authentication',
    );
  return { type: 'key', key };
};

export const resolveBedrockModel = async (
  modelId: string,
): Promise<BedrockModel> => {
  const settings = getProviderSettings('bedrock')?.bedrockSettings;
  const region = settings?.region;
  if (!isBedrockRegion(region))
    throw new Error('Set a valid AWS region in the Amazon Bedrock settings');
  const selection = parseBedrockModelId(modelId);
  if (!selection)
    throw new Error(
      'Use a Bedrock model ID in the form service/operation/model',
    );
  const auth = resolveAuth(settings?.useIam === true);
  const { createModel } = await import('./model');
  return createModel(modelId, { ...selection, region, auth });
};
