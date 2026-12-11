/**
 * Unit tests for VaultNamespaceBuilder.wipeVault
 *
 * All git I/O (VaultRepoStorage) and DB access are vi.mock'd so that tests
 * run without a real git bare repository or MongoDB instance.
 */

import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./vault-repo-storage.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('./vault-repo-storage.js')>();
  return {
    ...actual,
    deleteAllNamespaceRefs: vi.fn(),
    dropPackedNamespaceRefs: vi.fn(),
  };
});

vi.mock('../models/vault-namespace-state.js', () => ({
  VaultNamespaceStateModel: {
    find: vi.fn(),
    deleteAll: vi.fn(),
  },
}));

vi.mock('../models/vault-user-view.js', () => ({
  VaultUserViewModel: {
    deleteAll: vi.fn(),
  },
}));

vi.mock('../models/vault-page-placement.js', () => ({
  VaultPagePlacementModel: {
    deleteAll: vi.fn(),
  },
}));

vi.mock('../models/vault-sync-state.js', () => ({
  VaultSyncStateModel: {
    setContentFormatVersion: vi.fn(),
  },
}));

import { VaultNamespaceStateModel } from '../models/vault-namespace-state.js';
import { VaultPagePlacementModel } from '../models/vault-page-placement.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import { VaultUserViewModel } from '../models/vault-user-view.js';
import { wipeVault } from './vault-namespace-builder.js';
import { withNamespaceLock } from './vault-namespace-lock.js';
import * as VaultRepoStorage from './vault-repo-storage.js';

type MockFn = ReturnType<typeof vi.fn>;

/** Casts any value to a vi mock so callers can call .mockResolvedValue / .mockReturnValue. */
function asMock(fn: unknown): MockFn {
  // biome-ignore lint/suspicious/noExplicitAny: intentional any cast in test helper
  return fn as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  asMock(VaultRepoStorage.deleteAllNamespaceRefs).mockResolvedValue(undefined);
  asMock(VaultRepoStorage.dropPackedNamespaceRefs).mockResolvedValue(undefined);
  asMock(VaultNamespaceStateModel.deleteAll).mockResolvedValue(undefined);
  asMock(VaultUserViewModel.deleteAll).mockResolvedValue(undefined);
  asMock(VaultPagePlacementModel.deleteAll).mockResolvedValue(undefined);
  asMock(VaultSyncStateModel.setContentFormatVersion).mockResolvedValue(
    undefined,
  );
});

describe('wipeVault', () => {
  beforeEach(() => {
    asMock(VaultNamespaceStateModel.find).mockReturnValue({
      lean: () => Promise.resolve([{ namespace: 'public' }]),
    });
    asMock(VaultNamespaceStateModel.deleteAll).mockResolvedValue(undefined);
  });

  it('deletes every namespace ref, its state, the views and the placements, and records the content format', async () => {
    await wipeVault();

    expect(VaultRepoStorage.deleteAllNamespaceRefs).toHaveBeenCalled();
    expect(VaultNamespaceStateModel.deleteAll).toHaveBeenCalled();
    expect(VaultUserViewModel.deleteAll).toHaveBeenCalled();
    expect(VaultPagePlacementModel.deleteAll).toHaveBeenCalled();
    expect(VaultRepoStorage.dropPackedNamespaceRefs).toHaveBeenCalled();
    expect(VaultSyncStateModel.setContentFormatVersion).toHaveBeenCalledWith(
      VAULT_PLACEMENT_FORMAT_VERSION,
    );
  });

  it('records the content format after the last step of the wipe', async () => {
    await wipeVault();

    const [versionWrittenAt] = asMock(
      VaultSyncStateModel.setContentFormatVersion,
    ).mock.invocationCallOrder;
    const [packedDroppedAt] = asMock(VaultRepoStorage.dropPackedNamespaceRefs)
      .mock.invocationCallOrder;
    expect(versionWrittenAt).toBeGreaterThan(packedDroppedAt);
  });

  describe('when a step of the wipe fails', () => {
    const failure = new Error('wipe step failed');

    it.each([
      [
        'deleting the namespace refs',
        () => asMock(VaultRepoStorage.deleteAllNamespaceRefs),
      ],
      [
        'clearing the namespace state',
        () => asMock(VaultNamespaceStateModel.deleteAll),
      ],
      ['clearing the views', () => asMock(VaultUserViewModel.deleteAll)],
      [
        'clearing the placements',
        () => asMock(VaultPagePlacementModel.deleteAll),
      ],
    ])('leaves packed-refs in place and records no content format when %s fails', async (_step, failingStep) => {
      failingStep().mockRejectedValue(failure);

      await expect(wipeVault()).rejects.toThrow(failure);

      expect(VaultRepoStorage.dropPackedNamespaceRefs).not.toHaveBeenCalled();
      expect(
        VaultSyncStateModel.setContentFormatVersion,
      ).not.toHaveBeenCalled();
    });

    it('records no content format when dropping packed-refs fails', async () => {
      asMock(VaultRepoStorage.dropPackedNamespaceRefs).mockRejectedValue(
        failure,
      );

      await expect(wipeVault()).rejects.toThrow(failure);

      expect(
        VaultSyncStateModel.setContentFormatVersion,
      ).not.toHaveBeenCalled();
    });
  });
});

describe('namespace lock', () => {
  // The lock is module-wide state; a holder left open by a failed assertion
  // would stall every later test on the same namespace.
  const openHolders: Array<() => void> = [];

  afterEach(() => {
    for (const release of openHolders.splice(0)) {
      release();
    }
  });

  /** Holds the lock on the given namespaces until the returned release runs. */
  function holdNamespaces(namespaces: string[]): {
    release: () => void;
    held: Promise<void>;
  } {
    let release: () => void = () => {};
    const held = withNamespaceLock(
      namespaces,
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    openHolders.push(() => release());
    return { release: () => release(), held };
  }

  /** Lets every already-settled promise continuation run. */
  async function flush(): Promise<void> {
    await new Promise((r) => setImmediate(r));
  }

  it('wipeVault waits while any known namespace is held', async () => {
    asMock(VaultNamespaceStateModel.find).mockReturnValue({
      lean: () =>
        Promise.resolve([{ namespace: 'public' }, { namespace: 'group-g1' }]),
    });
    asMock(VaultNamespaceStateModel.deleteAll).mockResolvedValue(undefined);
    const holder = holdNamespaces(['group-g1']);

    const wiping = wipeVault();
    await flush();
    expect(VaultRepoStorage.deleteAllNamespaceRefs).not.toHaveBeenCalled();

    holder.release();
    await Promise.all([holder.held, wiping]);
    expect(VaultRepoStorage.deleteAllNamespaceRefs).toHaveBeenCalledTimes(1);
  });
});
