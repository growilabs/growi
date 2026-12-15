import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockSetApplyRetry } = vi.hoisted(() => ({
  mockSetApplyRetry: vi.fn(),
}));

vi.mock('../models/vault-sync-state.js', () => ({
  VaultSyncStateModel: {
    setApplyRetry: mockSetApplyRetry,
    getSingleton: vi.fn(),
  },
}));

import {
  createInstructionRetries,
  currentApplyRetry,
  forgetFailures,
  recordFailure,
} from './instruction-retry-state.js';

describe('currentApplyRetry', () => {
  beforeEach(() => {
    mockSetApplyRetry.mockReset();
    mockSetApplyRetry.mockResolvedValue(undefined);
  });

  it('is the retry last shown, and null once it is forgotten', async () => {
    const retries = createInstructionRetries();
    expect(currentApplyRetry()).toBeNull();

    const retry = await recordFailure(retries, 'i1', 'place-pages', 'boom');
    expect(currentApplyRetry()).toEqual(retry);

    await forgetFailures(retries, 'i1');
    expect(currentApplyRetry()).toBeNull();
  });

  it('keeps reporting the retry even when writing it to the DB fails', async () => {
    mockSetApplyRetry.mockRejectedValue(new Error('db down'));
    const retries = createInstructionRetries();

    const retry = await recordFailure(retries, 'i2', 'rebuild', 'boom');

    expect(currentApplyRetry()).toEqual(retry);
    await forgetFailures(retries, 'i2');
  });
});
