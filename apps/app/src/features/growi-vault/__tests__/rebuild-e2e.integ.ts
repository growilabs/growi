/**
 * Upgrading to the placement-based Vault: a Vault written before it has no
 * content format version, so it is refused until an admin rebuilds it.
 *
 * vault-manager is restarted on the repositories it wrote, with the format
 * version removed from the sync state, as it is after an upgrade.
 */

import { type IUserHasId, PageGrant } from '@growi/core';
import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { getVaultE2eHandle } from '../../../../test/setup/vault-e2e';
import { VaultSyncState } from '../server/models/vault-sync-state';
import { vaultManagerClient } from '../server/services/vault-manager-client';
import { VaultManagerHttpError } from '../server/services/vault-manager-http-error';
import { VAULT_E2E_CONFIG, VAULT_E2E_PAGES } from './fixture-contract';
import {
  bodyOf,
  createPages,
  findUser,
  idOf,
  mappedFile,
  memberTree,
  type Page,
  runAndWaitUntilPlaced,
  saveWithGrant,
} from './vault-e2e-helpers';

const ROOT = '/vault-e2e-upgrade';

const probeClone = async (): Promise<{
  status: number;
  retryAfter: string | null;
  message: string;
}> => {
  const res = await fetch(
    `${VAULT_E2E_CONFIG.baseUrl}/vault.git/info/refs?service=git-upload-pack`,
    {
      headers: {
        Authorization: `Basic ${Buffer.from(`x:${VAULT_E2E_CONFIG.member.pat}`).toString('base64')}`,
      },
      redirect: 'manual',
    },
  );
  return {
    status: res.status,
    retryAfter: res.headers.get('retry-after'),
    message: await res.text(),
  };
};

/**
 * Asks vault-manager itself for the member's view, past the gateway's own
 * readiness check: the HTTP status it answers with, 200 when it serves one.
 */
const vaultManagerComposeStatus = async (): Promise<number> => {
  try {
    await vaultManagerClient.composeView({
      reader: { userId: VAULT_E2E_CONFIG.member.userId, groupIds: [] },
      expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
    });
    return 200;
  } catch (err) {
    if (err instanceof VaultManagerHttpError) return err.status;
    throw err;
  }
};

const syncState = () => VaultSyncState.findById('singleton').lean();

describe('a Vault written before the content format version', () => {
  let admin: IUserHasId;
  let page: Page;
  let editedBody: string;
  let rebuild: Promise<void> | undefined;

  beforeAll(async () => {
    admin = await findUser(VAULT_E2E_CONFIG.admin.userId);
    [page] = await createPages([`${ROOT}/page`], admin);

    const handle = getVaultE2eHandle();
    await handle.stopVaultManager();
    try {
      await VaultSyncState.updateOne(
        { _id: 'singleton' },
        { $unset: { contentFormatVersion: '' } },
      );
    } finally {
      await handle.startVaultManager();
    }
  });

  afterAll(async () => {
    await rebuild;
  });

  it('refuses clones, saying the Vault must be rebuilt', async () => {
    expect(await vaultManagerClient.getHealth()).toMatchObject({
      formatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      formatState: 'rebuild-required',
    });
    expect(await vaultManagerComposeStatus()).toBe(503);

    const res = await probeClone();

    expect(res.status).toBe(503);
    expect(res.message).toMatch(/must be rebuilt/);
  });

  it('keeps the wiki editable', async () => {
    editedBody = `${bodyOf(page.path)}edited before the rebuild\n`;

    await runAndWaitUntilPlaced(
      () =>
        saveWithGrant(
          page,
          admin,
          { grant: PageGrant.GRANT_PUBLIC },
          editedBody,
        ),
      [idOf(page)],
    );

    expect((await probeClone()).status).toBe(503);
  });

  it('refuses clones, saying a rebuild is in progress, until vault-manager has rebuilt it', async () => {
    const handle = getVaultE2eHandle();
    // With vault-manager down the rebuild cannot finish before the probe.
    await handle.stopVaultManager();
    rebuild = handle.bootstrapper.wipeAndRebootstrap({
      triggerSource: 'admin-force-wipe',
    });
    try {
      await vi.waitFor(
        async () => {
          expect((await syncState())?.bootstrapState).toBe('verifying');
        },
        { timeout: 30_000, interval: 100 },
      );

      const res = await probeClone();

      expect(res.status).toBe(503);
      expect(res.retryAfter).not.toBeNull();
      expect(res.message).toMatch(/bootstrap in progress/);
    } finally {
      await handle.startVaultManager();
    }
    await rebuild;
    expect((await syncState())?.bootstrapState).toBe('done');
  });

  it('reports matching versions to the admin screen once the rebuild is done', async () => {
    expect(await vaultManagerClient.getHealth()).toMatchObject({
      formatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      formatState: 'ready',
    });
    const res = await fetch(`${VAULT_E2E_CONFIG.baseUrl}/vault-admin/status`);
    expect(res.status).toBe(200);
    const status: {
      data: { managerFormatVersion: number | null; versionMismatch: boolean };
    } = await res.json();

    expect(status.data).toMatchObject({
      managerFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      versionMismatch: false,
    });
  });

  it('serves clones of what the DB holds once the rebuild is done', async () => {
    expect(await vaultManagerComposeStatus()).toBe(200);
    expect((await probeClone()).status).toBe(200);
    expect(await memberTree(ROOT)).toEqual({
      [mappedFile(page.path)]: editedBody,
    });
    expect(await memberTree(VAULT_E2E_PAGES.publicDeep.path)).toEqual({
      [VAULT_E2E_PAGES.publicDeep.mappedFile]: VAULT_E2E_PAGES.publicDeep.body,
    });
  });
});
