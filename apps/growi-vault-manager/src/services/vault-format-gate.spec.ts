import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type {
  IVaultSyncState,
  IVaultSyncStateModel,
} from '../models/vault-sync-state.js';

const getSingleton = vi.hoisted(() =>
  vi.fn<IVaultSyncStateModel['getSingleton']>(),
);

vi.mock('../models/vault-sync-state.js', () => ({
  VaultSyncStateModel: { getSingleton },
}));

const seed = (contentFormatVersion?: number | null) =>
  getSingleton.mockResolvedValue(
    mock<IVaultSyncState>({ contentFormatVersion }),
  );

describe('VaultFormatGate', () => {
  let loadFormatState: typeof import('./vault-format-gate.js').loadFormatState;
  let readFormatState: typeof import('./vault-format-gate.js').readFormatState;

  // The gate caches its answer at module level, so each test gets a fresh copy.
  beforeEach(async () => {
    vi.resetModules();
    getSingleton.mockReset();
    ({ loadFormatState, readFormatState } = await import(
      './vault-format-gate.js'
    ));
  });

  it('says rebuild-required before any load has run, without reading the DB', () => {
    expect(readFormatState()).toEqual({
      kind: 'rebuild-required',
      contentFormatVersion: null,
    });
    expect(getSingleton).not.toHaveBeenCalled();
  });

  it('says rebuild-required with a null version when the sync state has no document', async () => {
    getSingleton.mockResolvedValue(null);
    await loadFormatState();
    expect(readFormatState()).toEqual({
      kind: 'rebuild-required',
      contentFormatVersion: null,
    });
  });

  it('says rebuild-required with a null version when the field is missing', async () => {
    seed(undefined);
    await loadFormatState();
    expect(readFormatState()).toEqual({
      kind: 'rebuild-required',
      contentFormatVersion: null,
    });
  });

  it('says rebuild-required with the stored version when it is older', async () => {
    seed(VAULT_PLACEMENT_FORMAT_VERSION - 1);
    await loadFormatState();
    expect(readFormatState()).toEqual({
      kind: 'rebuild-required',
      contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION - 1,
    });
  });

  it('says rebuild-required with the stored version when it is newer', async () => {
    seed(VAULT_PLACEMENT_FORMAT_VERSION + 1);
    await loadFormatState();
    expect(readFormatState()).toEqual({
      kind: 'rebuild-required',
      contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION + 1,
    });
  });

  it('says ready when the stored version equals the shared version', async () => {
    seed(VAULT_PLACEMENT_FORMAT_VERSION);
    await loadFormatState();
    expect(readFormatState()).toEqual({ kind: 'ready' });
  });

  it('changes the judgment only after the state is reloaded', async () => {
    seed(null);
    await loadFormatState();
    expect(readFormatState().kind).toBe('rebuild-required');

    // The rebuild wipe rewrites the stored version; the cached answer stays
    // until the next load, and no read happens per call.
    seed(VAULT_PLACEMENT_FORMAT_VERSION);
    expect(readFormatState().kind).toBe('rebuild-required');
    expect(getSingleton).toHaveBeenCalledTimes(1);

    await loadFormatState();
    expect(readFormatState()).toEqual({ kind: 'ready' });
  });

  it('rejects when the read fails and keeps answering rebuild-required', async () => {
    getSingleton.mockRejectedValue(new Error('db down'));
    const failure = await loadFormatState().then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ message: 'db down' });
    expect(readFormatState()).toEqual({
      kind: 'rebuild-required',
      contentFormatVersion: null,
    });
  });
});
