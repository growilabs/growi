import {
  VAULT_CLIENT_FORMAT_HEADER,
  VAULT_PLACEMENT_FORMAT_VERSION,
} from '@growi/core/dist/interfaces/vault';
import type { NextFunction, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { mock, mockFn } from 'vitest-mock-extended';

import { ClientFormatGuard } from './client-format-guard.js';

function run(headers: Record<string, string>) {
  const req = { headers };
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const res = mock<Response>({ status });
  const next = mockFn<NextFunction>();
  new ClientFormatGuard().use(req, res, next);
  return { status, json, next };
}

describe('ClientFormatGuard', () => {
  it('passes a request that carries the current format version', () => {
    const { status, next } = run({
      [VAULT_CLIENT_FORMAT_HEADER]: String(VAULT_PLACEMENT_FORMAT_VERSION),
    });

    expect(next).toHaveBeenCalledOnce();
    expect(status).not.toHaveBeenCalled();
  });

  it('refuses a request without the header with 409 and explains the version pairing', () => {
    const { status, json, next } = run({});

    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(409);
    const message = json.mock.calls[0][0].message as string;
    expect(message).toContain('GROWI v8.0 or earlier');
    expect(message).toContain('GROWI v8.1 or later');
    expect(message).toContain('vault-manager 1.x');
  });

  it('refuses a request with a different format version as a mismatch', () => {
    const { status, json, next } = run({
      [VAULT_CLIENT_FORMAT_HEADER]: String(VAULT_PLACEMENT_FORMAT_VERSION + 1),
    });

    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(409);
    expect(json.mock.calls[0][0].message).toContain('format version mismatch');
  });

  it('refuses a header that is not a number as a mismatch', () => {
    const { status, next } = run({ [VAULT_CLIENT_FORMAT_HEADER]: 'abc' });

    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(409);
  });
});
