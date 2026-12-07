import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import mongoose from 'mongoose';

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
 * Wait until vault-manager has drained the outbox (no unprocessed
 * vault_instructions remain). The apps/app dispatcher only WRITES the
 * instructions; vault-manager applies them asynchronously via its change
 * stream, so the cloned tree only reflects them after the outbox is empty.
 */
export async function waitForInstructionsDrained(
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let pending = -1;
  while (Date.now() < deadline) {
    // biome-ignore lint/performance/noAwaitInLoops: poll-and-back-off pattern
    pending = await db()
      .collection('vault_instructions')
      .countDocuments({ processedAt: null });
    if (pending === 0) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(
    `vault-manager did not drain vault_instructions within ${timeoutMs}ms (${pending} still pending)`,
  );
}
