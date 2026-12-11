import type {
  VaultApplyRetry,
  VaultInstructionOp,
} from '@growi/core/dist/interfaces/vault';
import { loggerFactory } from '@growi/logger';

import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import { shouldReportRetry } from './instruction-retry-schedule.js';

const logger = loggerFactory('growi:vault-manager:instruction-retry-state');

/**
 * The placement instructions that failed and are being requeued, kept by the
 * watcher for as long as it runs. Never stored: a restart starts counting again
 * (attempts are not written per retry, see research.md).
 */
export interface InstructionRetries {
  readonly byInstruction: Map<string, VaultApplyRetry>;
  /** The instruction vault_sync_state.applyRetry was last written for; null when it was cleared. */
  shown: string | null;
}

// The retry last shown, mirroring vault_sync_state.applyRetry (so it follows the
// same thinning) but readable without a DB query, for /health.
let shownRetry: VaultApplyRetry | null = null;

/** The retry last shown to administrators, or null when none is. */
export const currentApplyRetry = (): VaultApplyRetry | null => shownRetry;

export const createInstructionRetries = (): InstructionRetries => ({
  byInstruction: new Map(),
  shown: null,
});

/** applyRetry is shown to administrators only; failing to write it never fails the instruction. */
async function showRetry(
  retries: InstructionRetries,
  instructionId: string | null,
  retry: VaultApplyRetry | null,
): Promise<void> {
  retries.shown = instructionId;
  shownRetry = retry;
  try {
    await VaultSyncStateModel.setApplyRetry(retry);
  } catch (err) {
    logger.warn(
      { instructionId, err: err instanceof Error ? err.message : String(err) },
      'instruction-retry-state: failed to update applyRetry',
    );
  }
}

/**
 * Counts one more failure of the instruction and returns its retry state;
 * writes that state to vault_sync_state on attempt 1 and every 20th
 * (research.md P18).
 */
export async function recordFailure(
  retries: InstructionRetries,
  instructionId: string,
  op: VaultInstructionOp,
  lastError: string,
): Promise<VaultApplyRetry> {
  const previous = retries.byInstruction.get(instructionId);
  const retry: VaultApplyRetry = {
    op,
    attempts: (previous?.attempts ?? 0) + 1,
    since: previous?.since ?? new Date(),
    lastError,
  };
  retries.byInstruction.set(instructionId, retry);
  if (shouldReportRetry(retry.attempts)) {
    await showRetry(retries, instructionId, retry);
  }
  return retry;
}

/** After an instruction succeeds or leaves the queue, shows another one still failing, or none. */
export async function forgetFailures(
  retries: InstructionRetries,
  instructionId: string,
): Promise<void> {
  if (!retries.byInstruction.delete(instructionId)) {
    return;
  }
  if (retries.shown !== instructionId) {
    return;
  }
  const [next] = [...retries.byInstruction].slice(-1);
  await showRetry(retries, next?.[0] ?? null, next?.[1] ?? null);
}

/** Forgets the retry a previous process reported: none of its retries goes on in this one. */
export async function clearReportedRetry(): Promise<void> {
  const state = await VaultSyncStateModel.getSingleton();
  if (state?.applyRetry != null) {
    await VaultSyncStateModel.setApplyRetry(null);
  }
}
