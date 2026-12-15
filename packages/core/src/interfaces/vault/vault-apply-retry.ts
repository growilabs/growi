import type { VaultInstructionOp } from './vault-instruction.js';

/** An instruction that keeps failing in vault-manager and is being retried. */
export interface VaultApplyRetry {
  readonly op: VaultInstructionOp;
  readonly attempts: number;
  readonly since: Date;
  readonly lastError: string;
}
