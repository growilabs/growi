/**
 * Unit tests for HealthController
 *
 * Mongoose connection state and fs.promises.access are mocked so that
 * tests run without a real MongoDB or filesystem.
 */

import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import type { Response } from 'express';
import mongoose from 'mongoose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks — declared before importing the module under test
// ---------------------------------------------------------------------------

vi.mock('../services/vault-repo-storage.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../services/vault-repo-storage.js')>();
  return {
    ...actual,
    getRepoPath: vi.fn(() => '/data/vault-repo.git'),
  };
});

const { mockReadFormatState, mockGetSingleton, mockCurrentApplyRetry } =
  vi.hoisted(() => ({
    mockReadFormatState: vi.fn(),
    mockGetSingleton: vi.fn(),
    mockCurrentApplyRetry: vi.fn(),
  }));

vi.mock('../services/instruction-retry-state.js', () => ({
  currentApplyRetry: mockCurrentApplyRetry,
}));

vi.mock('../services/vault-format-gate.js', () => ({
  readFormatState: mockReadFormatState,
}));

vi.mock('../models/vault-sync-state.js', () => ({
  VaultSyncStateModel: { getSingleton: mockGetSingleton },
}));

// ---------------------------------------------------------------------------
// Module under test (imported after mocks are declared)
// ---------------------------------------------------------------------------

import { HealthController } from './health-controller.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRes() {
  const json = vi.fn().mockReturnThis();
  const status = vi.fn().mockReturnValue({ json });
  return { res: { status, json } as unknown as Response, status, json };
}

/**
 * Sets mongoose.connection.readyState to the given value.
 * mongoose.connection is a getter-backed property on the Connection prototype,
 * so we target the object directly via vi.spyOn on the prototype.
 */
function setMongoReadyState(value: number): void {
  Object.defineProperty(mongoose.connection, 'readyState', {
    value,
    configurable: true,
    writable: true,
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('HealthController', () => {
  let controller: HealthController;
  let accessSpy: { mockRejectedValue: (v: unknown) => void };

  beforeEach(async () => {
    controller = new HealthController();
    // Default: fs.access succeeds (repo exists)
    const fsModule = await import('node:fs');
    accessSpy = vi
      .spyOn(fsModule.promises, 'access')
      .mockResolvedValue(undefined);
    // Default: MongoDB connected
    setMongoReadyState(1);
    mockReadFormatState.mockReturnValue({ kind: 'ready' });
    mockGetSingleton.mockResolvedValue(null);
    mockCurrentApplyRetry.mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // Happy path
  // -------------------------------------------------------------------------

  describe('when all checks pass', () => {
    it('responds with 200 and { status: "ok" }', async () => {
      const { res, status, json } = makeRes();

      await controller.check(res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({
        status: 'ok',
        formatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
        formatState: 'ready',
        applyRetry: null,
      });
      expect(mockGetSingleton).not.toHaveBeenCalled();
    });

    it('reports rebuild-required while the vault content needs a rebuild', async () => {
      mockReadFormatState.mockReturnValue({
        kind: 'rebuild-required',
        contentFormatVersion: null,
      });
      const { res, status, json } = makeRes();

      await controller.check(res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'ok',
          formatState: 'rebuild-required',
        }),
      );
    });

    it('stays ok and carries the retrying instruction without its error message', async () => {
      const retry = {
        op: 'place-pages',
        attempts: 3,
        since: new Date('2026-12-01T00:00:00Z'),
        lastError: 'boom',
      };
      mockCurrentApplyRetry.mockReturnValue(retry);
      const { res, status, json } = makeRes();

      await controller.check(res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'ok',
          applyRetry: {
            op: 'place-pages',
            attempts: 3,
            since: '2026-12-01T00:00:00.000Z',
          },
        }),
      );
      expect(mockGetSingleton).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // MongoDB failure
  // -------------------------------------------------------------------------

  describe('when MongoDB is disconnected', () => {
    it('responds with 503 and details.mongo === "error"', async () => {
      setMongoReadyState(0); // disconnected

      const { res, status, json } = makeRes();

      await controller.check(res);

      expect(status).toHaveBeenCalledWith(503);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'error',
          details: expect.objectContaining({ mongo: 'error' }),
        }),
      );
    });
  });

  // -------------------------------------------------------------------------
  // Bare repo directory missing
  // -------------------------------------------------------------------------

  describe('when the bare repo directory is inaccessible', () => {
    it('responds with 503 and details.bareRepo === "error"', async () => {
      accessSpy.mockRejectedValue(
        Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
      );

      const { res, status, json } = makeRes();

      await controller.check(res);

      expect(status).toHaveBeenCalledWith(503);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'error',
          details: expect.objectContaining({ bareRepo: 'error' }),
        }),
      );
    });
  });
});
