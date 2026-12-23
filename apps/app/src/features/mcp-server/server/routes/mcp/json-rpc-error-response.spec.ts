import express from 'express';
import request from 'supertest';

import {
  type JsonRpcErrorKind,
  respondJsonRpcError,
} from './json-rpc-error-response';

const buildApp = (kind: JsonRpcErrorKind) => {
  const app = express();
  app.post('/mcp', (_req, res) => {
    respondJsonRpcError(res, kind);
  });
  return app;
};

describe('respondJsonRpcError', () => {
  it.each<[JsonRpcErrorKind, number, number]>([
    ['unauthorized', 401, -32000],
    ['forbidden', 403, -32000],
    ['tooManyRequests', 429, -32000],
    ['invalidRequest', 400, -32600],
    ['internalError', 500, -32603],
  ])('%s responds with HTTP %i and JSON-RPC code %i', async (kind, status, code) => {
    const res = await request(buildApp(kind)).post('/mcp');

    expect(res.status).toBe(status);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual({
      jsonrpc: '2.0',
      error: { code, message: expect.any(String) },
      id: null,
    });
    expect(res.body.error.message).not.toBe('');
  });

  it.each<JsonRpcErrorKind>([
    'unauthorized',
    'forbidden',
    'tooManyRequests',
    'invalidRequest',
    'internalError',
  ])('%s sets no WWW-Authenticate and does not redirect', async (kind) => {
    const res = await request(buildApp(kind)).post('/mcp');

    expect(res.headers['www-authenticate']).toBeUndefined();
    expect(res.headers.location).toBeUndefined();
  });

  it('gives each kind a distinct message', async () => {
    const kinds: JsonRpcErrorKind[] = [
      'unauthorized',
      'forbidden',
      'tooManyRequests',
      'invalidRequest',
      'internalError',
    ];
    const messages = await Promise.all(
      kinds.map(
        async (k) =>
          (await request(buildApp(k)).post('/mcp')).body.error.message,
      ),
    );
    expect(new Set(messages).size).toBe(kinds.length);
  });
});
