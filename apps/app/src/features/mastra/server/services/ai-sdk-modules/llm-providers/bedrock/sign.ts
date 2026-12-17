import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { Sha256 } from '@smithy/core/checksum';
import { HttpRequest } from '@smithy/core/protocols';
import { SignatureV4 } from '@smithy/signature-v4';

import type { Route } from './route';

const credentials = defaultProvider();

export const signRequest = async (
  region: string,
  { runtime, url }: Route,
  headers: Record<string, string>,
  body: string,
): Promise<Record<string, string>> => {
  const signer = new SignatureV4({
    credentials,
    region,
    service: runtime ? 'bedrock' : 'bedrock-mantle',
    sha256: Sha256,
  });
  const signed = await signer.sign(
    new HttpRequest({
      method: 'POST',
      protocol: url.protocol,
      hostname: url.hostname,
      path: url.pathname,
      headers: { ...headers, host: url.host },
      body,
    }),
  );
  return signed.headers;
};
