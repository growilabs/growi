// PROVISIONAL(remote-mcp-server-oauth): delete this file together with ./auth-failure-response.ts.
import express from 'express';
import request from 'supertest';

import { respondAuthFailure } from './auth-failure-response';
import type { McpAuthFailureReason } from './types';

const REASONS: readonly McpAuthFailureReason[] = [
  'missing_token',
  'invalid_token',
  'insufficient_scope',
];

const respondFor = (reason: McpAuthFailureReason) => {
  const app = express();
  app.post('/mcp', (req, res) => {
    respondAuthFailure(req, res, reason);
  });
  return request(app).post('/mcp');
};

describe('respondAuthFailure', () => {
  it.each(
    REASONS,
  )('%s responds 401 with a JSON-RPC error, no WWW-Authenticate and no redirect', async (reason) => {
    const res = await respondFor(reason);

    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      jsonrpc: '2.0',
      error: { code: expect.any(Number), message: expect.any(String) },
      id: null,
    });
    expect(res.headers['www-authenticate']).toBeUndefined();
    expect(res.headers.location).toBeUndefined();
  });

  it('gives every reason an identical response body', async () => {
    const bodies = await Promise.all(
      REASONS.map(async (reason) => (await respondFor(reason)).text),
    );

    expect(new Set(bodies).size).toBe(1);
  });
});
