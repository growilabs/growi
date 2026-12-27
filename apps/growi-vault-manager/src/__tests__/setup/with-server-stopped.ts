import mongoose from 'mongoose';

import { VaultInstructionModel } from '../../models/vault-instruction.js';
import { restartIntegServer } from './integ-server.js';

export interface WithServerStoppedOptions {
  /** Runs after the scenario, before vault_instructions is emptied. */
  readonly cleanup?: () => Promise<void>;
}

/**
 * Runs `scenario` while this worker's in-process server is stopped, so its
 * change stream cannot pick up and apply the instructions the scenario seeds.
 * vault_instructions is emptied before and after; the server is booted again
 * afterwards even when the scenario fails.
 *
 * Kept out of integ-server.ts: that setup file is loaded before a test file's
 * vi.mock calls take effect, so importing models from it would bypass them.
 */
export async function withServerStopped(
  scenario: () => Promise<void>,
  options: WithServerStoppedOptions = {},
): Promise<void> {
  let failure: unknown;
  await restartIntegServer(async () => {
    await mongoose.connect(process.env.MONGO_URI as string);
    try {
      await VaultInstructionModel.init();
      await VaultInstructionModel.deleteMany({});
      await scenario();
    } catch (error) {
      failure = error;
    } finally {
      await options.cleanup?.();
      await VaultInstructionModel.deleteMany({});
      await mongoose.disconnect();
    }
  });
  if (failure != null) {
    throw failure;
  }
}
