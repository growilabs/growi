import type {
  VaultInstructionDoc,
  VaultInstructionOp,
} from '@growi/core/dist/interfaces/vault';
import { loggerFactory } from '@growi/logger';

import {
  type IVaultInstructionDocument,
  VaultInstructionModel,
} from '../models/vault-instruction.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import {
  type FailurePolicy,
  failurePolicyFor,
  scheduleFor,
  shouldReportRetry,
} from './instruction-failure-policy.js';
import {
  type RetryOptions,
  type RetryResult,
  retryWithBackoff,
} from './retry-with-backoff.js';
import * as VaultNamespaceBuilder from './vault-namespace-builder.js';

const logger = loggerFactory('growi:vault-manager:vault-instruction-processor');

export type InstructionOutcome =
  | 'processed'
  | 'skipped'
  | 'abandoned'
  | 'aborted';

export interface ProcessInstructionOptions {
  readonly signal: AbortSignal;
  /** Injectable wait; real waiting is used when omitted. */
  readonly sleep?: RetryOptions['sleep'];
}

/**
 * Callers must not run two at once. Attempts are never written per retry, only
 * on abandon (see research.md, "試行回数は、諦めるときにだけ DB に書く").
 */
export async function processInstruction(
  instructionId: string,
  options: ProcessInstructionOptions,
): Promise<InstructionOutcome> {
  const doc = await loadPendingInstruction(instructionId);
  if (doc == null) {
    return 'skipped';
  }

  const found = failurePolicyFor(doc.op);
  if (found == null) {
    await abandon(doc, 0, `op "${doc.op}" has no failure policy`);
    return 'abandoned';
  }

  const instruction = toInstruction(doc, found.op);
  const result = await applyWithRetry(instruction, found.policy, options);
  switch (result.status) {
    case 'succeeded':
      await recordProcessed(doc);
      return 'processed';
    case 'exhausted':
      await abandon(doc, result.attempts, errorMessage(result.lastError));
      return 'abandoned';
    case 'aborted':
      return 'aborted';
  }
}

async function loadPendingInstruction(
  instructionId: string,
): Promise<IVaultInstructionDocument | null> {
  const doc = await VaultInstructionModel.findById(instructionId);
  if (doc == null || doc.processedAt != null || doc.abandonedAt != null) {
    return null;
  }
  return doc;
}

function toInstruction(
  doc: IVaultInstructionDocument,
  op: VaultInstructionOp,
): VaultInstructionDoc {
  return {
    // Mongoose stores _id as an ObjectId; the shared contract declares a string.
    _id: String(doc._id),
    op,
    payload: doc.payload,
    issuedAt: doc.issuedAt,
    processedAt: doc.processedAt,
    abandonedAt: doc.abandonedAt,
    attempts: doc.attempts,
    lastError: doc.lastError,
  };
}

function applyWithRetry(
  instruction: VaultInstructionDoc,
  policy: FailurePolicy,
  options: ProcessInstructionOptions,
): Promise<RetryResult<void>> {
  const reportsLongRetries = policy.kind === 'retry-until-success';
  return retryWithBackoff(
    () => VaultNamespaceBuilder.applyInstruction(instruction),
    {
      schedule: scheduleFor(policy),
      signal: options.signal,
      sleep: options.sleep,
      onFailure: ({ attempt, error }) => {
        const payload = {
          instructionId: instruction._id,
          op: instruction.op,
          attempt,
          error: errorMessage(error),
          err: error,
        };
        logger.debug(payload, 'vault-instruction-processor: apply failed');
        if (reportsLongRetries && shouldReportRetry(attempt)) {
          logger.error(
            payload,
            'vault-instruction-processor: still retrying an instruction that must succeed',
          );
        }
      },
    },
  );
}

async function recordProcessed(doc: IVaultInstructionDocument): Promise<void> {
  await doc.markProcessed();
  try {
    await VaultSyncStateModel.touchLastProcessedAt();
  } catch (err) {
    logger.warn(
      { instructionId: String(doc._id), err: errorMessage(err) },
      'vault-instruction-processor: failed to update lastProcessedAt',
    );
  }
}

async function abandon(
  doc: IVaultInstructionDocument,
  attempts: number,
  lastError: string,
): Promise<void> {
  await doc.markAbandoned(attempts, lastError);
  logger.error(
    { instructionId: String(doc._id), op: doc.op, attempts, lastError },
    'vault-instruction-processor: instruction abandoned',
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message === '' ? error.name : error.message;
  }
  return String(error);
}
