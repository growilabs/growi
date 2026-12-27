/**
 * Integration tests for the vault-manager owned placement fields of
 * VaultSyncStateModel against a real MongoDB.
 *
 * The singleton is shared with this worker's running server (it writes the
 * watcher fields), so the tests only set and remove the fields they own.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { VaultSyncStateModel } from '../models/vault-sync-state.js';

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'VaultSyncStateModel placement fields (integration)',
  () => {
    afterEach(async () => {
      await VaultSyncStateModel.updateOne(
        { _id: 'singleton' },
        { $unset: { contentFormatVersion: '', applyRetry: '' } },
      );
    });

    it('stores the content format version', async () => {
      await VaultSyncStateModel.setContentFormatVersion(1);
      expect(
        (await VaultSyncStateModel.getSingleton())?.contentFormatVersion,
      ).toBe(1);

      await VaultSyncStateModel.setContentFormatVersion(2);
      expect(
        (await VaultSyncStateModel.getSingleton())?.contentFormatVersion,
      ).toBe(2);
    });

    it('stores the retry state and clears it', async () => {
      const retry = {
        op: 'place-pages' as const,
        attempts: 20,
        since: new Date('2026-12-01T00:00:00Z'),
        lastError: 'ENOSPC',
      };

      await VaultSyncStateModel.setApplyRetry(retry);
      expect((await VaultSyncStateModel.getSingleton())?.applyRetry).toEqual(
        retry,
      );

      await VaultSyncStateModel.setApplyRetry(null);
      expect((await VaultSyncStateModel.getSingleton())?.applyRetry).toBeNull();
    });

    it('keeps the placement fields when the watcher fields are updated', async () => {
      const retry = {
        op: 'reconcile' as const,
        attempts: 1,
        since: new Date('2026-12-01T00:00:00Z'),
        lastError: 'boom',
      };
      await VaultSyncStateModel.setContentFormatVersion(1);
      await VaultSyncStateModel.setApplyRetry(retry);

      await VaultSyncStateModel.updateWatcherFields({
        lastProcessedAt: new Date(),
        watcherInstanceId: 'another-instance',
      });

      const state = await VaultSyncStateModel.getSingleton();
      expect(state?.contentFormatVersion).toBe(1);
      expect(state?.applyRetry).toEqual(retry);
    });
  },
);
