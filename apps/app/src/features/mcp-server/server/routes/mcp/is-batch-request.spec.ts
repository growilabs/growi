import { isBatchRequest } from './is-batch-request';

describe('isBatchRequest', () => {
  it.each([
    ['an array of calls', [{ jsonrpc: '2.0', method: 'ping', id: 1 }]],
    ['an empty array', []],
  ])('is true for %s', (_label, body) => {
    expect(isBatchRequest(body)).toBe(true);
  });

  it.each([
    ['a single JSON-RPC object', { jsonrpc: '2.0', method: 'ping', id: 1 }],
    ['undefined', undefined],
    ['null', null],
    ['a string', '[]'],
    ['a number', 1],
  ])('is false for %s', (_label, body) => {
    expect(isBatchRequest(body)).toBe(false);
  });
});
