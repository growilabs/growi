import type { VaultInstruction as Instruction } from '@growi/core/dist/interfaces/vault';

import { VaultInstruction } from '~/features/growi-vault/server/models/vault-instruction';
import loggerFactory from '~/utils/logger';

const logger = loggerFactory(
  'growi:features:growi-vault:service:vault-instruction-writer',
);

/**
 * Attempt a vault_instructions write and retry once on transient failure.
 * Decoupled from page-edit response: failures are logged as WARN rather than
 * surfaced to the caller.
 *
 * @returns whether the write succeeded
 */
const writeWithRetry = async (
  writeFn: () => Promise<void>,
  description: string,
): Promise<boolean> => {
  try {
    await writeFn();
    return true;
  } catch (firstError) {
    logger.warn(
      { error: firstError },
      `vault-instruction-writer: write failed (${description}), retrying…`,
    );
    try {
      await writeFn();
      return true;
    } catch (secondError) {
      logger.warn(
        { error: secondError },
        `vault-instruction-writer: write failed after retry (${description})`,
      );
      return false;
    }
  }
};

/**
 * Write one placement instruction to vault_instructions.
 *
 * @returns false when the write failed twice (the failure is logged)
 */
export const writeInstruction = (instruction: Instruction): Promise<boolean> =>
  writeWithRetry(
    () =>
      VaultInstruction.create({
        op: instruction.op,
        payload: instruction.payload,
        issuedAt: new Date(),
      }).then(() => undefined),
    instruction.op,
  );
