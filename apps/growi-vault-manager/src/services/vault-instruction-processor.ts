import type {
  LegacyVaultInstructionOp,
  VaultInstructionDoc,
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
  UNBOUNDED_RETRY_SCHEDULE,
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
 * Database reads and records are retried until they succeed or the signal
 * aborts, so an unavailable database never makes this reject.
 */
export async function processInstruction(
  instructionId: string,
  options: ProcessInstructionOptions,
): Promise<InstructionOutcome> {
  const loaded = await retryDatabaseStep(
    () => loadPendingInstruction(instructionId),
    { instructionId, action: 'reload' },
    options,
  );
  if (loaded.status !== 'succeeded') {
    return 'aborted';
  }
  const doc = loaded.value;
  if (doc == null) {
    return 'skipped';
  }

  const found = failurePolicyFor(doc.op);
  if (found == null) {
    return abandon(doc, 0, `op "${doc.op}" has no failure policy`, options);
  }

  const instruction = toInstruction(doc, found.op);
  const result = await applyWithRetry(instruction, found.policy, options);
  switch (result.status) {
    case 'succeeded':
      return recordProcessed(doc, options);
    case 'exhausted':
      return abandon(
        doc,
        result.attempts,
        errorMessage(result.lastError),
        options,
      );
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
  op: LegacyVaultInstructionOp,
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

/** Never 'exhausted': the unbounded schedule repeats its last delay. */
function retryDatabaseStep<T>(
  step: () => Promise<T>,
  context: { readonly instructionId: string; readonly action: string },
  options: ProcessInstructionOptions,
): Promise<RetryResult<T>> {
  return retryWithBackoff(step, {
    schedule: UNBOUNDED_RETRY_SCHEDULE,
    signal: options.signal,
    sleep: options.sleep,
    onFailure: ({ attempt, error }) => {
      const payload = {
        ...context,
        attempt,
        error: errorMessage(error),
        err: error,
      };
      if (shouldReportRetry(attempt)) {
        logger.error(
          payload,
          'vault-instruction-processor: database step failed; retrying until it succeeds',
        );
      } else {
        logger.debug(
          payload,
          'vault-instruction-processor: database step failed',
        );
      }
    },
  });
}

/**
 * Like retryDatabaseStep, but when the signal has already aborted it still
 * makes exactly one attempt, under a signal that aborts once that attempt ends.
 */
function retryDatabaseStepAttemptingOnce<T>(
  step: () => Promise<T>,
  context: { readonly instructionId: string; readonly action: string },
  options: ProcessInstructionOptions,
): Promise<RetryResult<T>> {
  if (!options.signal.aborted) {
    return retryDatabaseStep(step, context, options);
  }
  const once = new AbortController();
  return retryDatabaseStep(
    async () => {
      try {
        return await step();
      } finally {
        once.abort();
      }
    },
    context,
    { ...options, signal: once.signal },
  );
}

function applyWithRetry(
  instruction: VaultInstructionDoc,
  policy: FailurePolicy,
  options: ProcessInstructionOptions,
): Promise<RetryResult<void>> {
  const reportsLongRetries = policy.kind === 'retry-until-success';
  return retryWithBackoff(applyOrCompleteRecording(instruction), {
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
  });
}

/** Once the namespace ref has moved, later attempts only finish recording its state. */
function applyOrCompleteRecording(
  instruction: VaultInstructionDoc,
): () => Promise<void> {
  let completeRecording: (() => Promise<void>) | null = null;
  return async () => {
    if (completeRecording != null) {
      await completeRecording();
      return;
    }
    try {
      await VaultNamespaceBuilder.applyInstruction(instruction);
    } catch (error) {
      // Picks only what the next attempt runs, never retry/abandon (2.6; design.md InstructionProcessor).
      if (
        error instanceof VaultNamespaceBuilder.NamespaceStateNotRecordedError
      ) {
        completeRecording = error.completeRecording;
      }
      throw error;
    }
  };
}

async function recordProcessed(
  doc: IVaultInstructionDocument,
  options: ProcessInstructionOptions,
): Promise<'processed' | 'aborted'> {
  const instructionId = String(doc._id);
  // An applied instruction left unrecorded is applied again on the next start
  // (research.md, "処理済みの記録と「諦めた」の記録は、成功するまで再試行する").
  const recorded = await retryDatabaseStepAttemptingOnce(
    () => doc.markProcessed(),
    { instructionId, action: 'markProcessed' },
    options,
  );
  if (recorded.status !== 'succeeded') {
    return 'aborted';
  }
  try {
    await VaultSyncStateModel.touchLastProcessedAt();
  } catch (err) {
    logger.warn(
      { instructionId, err: errorMessage(err) },
      'vault-instruction-processor: failed to update lastProcessedAt',
    );
  }
  return 'processed';
}

async function abandon(
  doc: IVaultInstructionDocument,
  attempts: number,
  lastError: string,
  options: ProcessInstructionOptions,
): Promise<'abandoned' | 'aborted'> {
  const instructionId = String(doc._id);
  const recorded = await retryDatabaseStep(
    () => doc.markAbandoned(attempts, lastError),
    { instructionId, action: 'markAbandoned' },
    options,
  );
  if (recorded.status !== 'succeeded') {
    return 'aborted';
  }
  logger.error(
    { instructionId, op: doc.op, attempts, lastError },
    'vault-instruction-processor: instruction abandoned',
  );
  return 'abandoned';
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message === '' ? error.name : error.message;
  }
  return String(error);
}
