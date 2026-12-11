import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import mongoose from 'mongoose';
import { expect, vi } from 'vitest';

import { VAULT_E2E_CONFIG } from './fixture-contract';

const execFileAsync = promisify(execFile);

export function db(): import('mongodb').Db {
  const conn = mongoose.connection.db;
  if (conn == null) {
    throw new Error(
      'mongoose connection not established. The vault E2E setup must run before these tests.',
    );
  }
  return conn;
}

/** Clone with the PAT as URL credentials; git sends them after the gateway's 401 challenge. */
export async function cloneAuthenticated(pat: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'growi-vault-clone-'));
  const url = new URL(`${VAULT_E2E_CONFIG.baseUrl}/vault.git`);
  url.username = 'x';
  url.password = pat;
  await execFileAsync('git', ['clone', url.toString(), dir], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return dir;
}

export async function listFiles(repoDir: string): Promise<string[]> {
  const { stdout } = await execFileAsync('git', ['-C', repoDir, 'ls-files']);
  return stdout.trim().split('\n').filter(Boolean);
}

/**
 * Runs `emit`, which emits PageService events on the notifier's emitter, then
 * waits until vault-manager has processed a place-pages instruction for every
 * page id.
 *
 * The notifier writes without waiting, so an empty outbox right after the
 * emit says nothing; the wait is on the instructions issued since the emit.
 */
export async function emitAndWaitUntilPlaced(
  emit: () => void,
  pageIds: readonly string[],
): Promise<void> {
  const since = new Date();
  emit();
  await vi.waitFor(
    async () => {
      const issued = await db()
        .collection('vault_instructions')
        .find({
          op: 'place-pages',
          issuedAt: { $gte: since },
          'payload.pageIds': { $in: [...pageIds] },
        })
        .toArray();
      const abandoned = issued.find((doc) => doc.abandonedAt != null);
      if (abandoned != null) {
        throw new Error(
          `vault-manager abandoned a place-pages instruction: ${abandoned.lastError}`,
        );
      }
      const placed = new Set(
        issued
          .filter((doc) => doc.processedAt != null)
          .flatMap((doc) => doc.payload.pageIds as string[]),
      );
      expect(pageIds.filter((id) => !placed.has(id))).toEqual([]);
    },
    { timeout: 30_000, interval: 100 },
  );
}
