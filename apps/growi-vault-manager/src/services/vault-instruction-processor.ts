import type {
  VaultInstruction,
  VaultInstructionOp,
  VaultReconcileRunFailure,
} from '@growi/core/dist/interfaces/vault';
import { loggerFactory } from '@growi/logger';

import {
  type IVaultInstructionDocument,
  isVaultInstructionOp,
  toStoredInstruction,
  VaultInstructionModel,
} from '../models/vault-instruction.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import { CLIENT_PAIRING_EXPLANATION } from './client-pairing-message.js';
import { errorMessage } from './error-message.js';
import {
  requeueDelayMs,
  shouldReportRetry,
  UNBOUNDED_RETRY_SCHEDULE,
} from './instruction-retry-schedule.js';
import {
  createInstructionRetries,
  forgetFailures,
  type InstructionRetries,
  recordFailure,
} from './instruction-retry-state.js';
import { placePages } from './placement/index.js';
import {
  failRun,
  runRebuildStep,
  runReconcileStep,
  type StepResult,
} from './reconcile/index.js';
import { logRetryFailure } from './retry-log.js';
import {
  type RetryOptions,
  type RetryResult,
  retryWithBackoff,
} from './retry-with-backoff.js';
import { readFormatState } from './vault-format-gate.js';
import * as VaultNamespaceBuilder from './vault-namespace-builder.js';

const logger = loggerFactory('growi:vault-manager:vault-instruction-processor');

/** The instruction stays unprocessed; the caller puts it back at the tail of its queue. */
export interface InstructionRequeue {
  readonly kind: 'requeue';
  /** How long to wait before putting it back; 0 to put it back at once. */
  readonly delayMs: number;
}

export type InstructionOutcome =
  | 'processed'
  | 'skipped'
  | 'abandoned'
  | 'aborted'
  | InstructionRequeue;

export interface ProcessInstructionOptions {
  readonly signal: AbortSignal;
  /** Injectable wait; real waiting is used when omitted. */
  readonly sleep?: RetryOptions['sleep'];
  /** Failures counted across requeues; a fresh count for this call alone when omitted. */
  readonly retries?: InstructionRetries;
}

const REQUEUE_NOW: InstructionRequeue = { kind: 'requeue', delayMs: 0 };
const FINISHED: StepResult = { kind: 'finished' };
const RUN_OPS: readonly VaultInstructionOp[] = ['reconcile', 'rebuild'];
const isRunOp = (op: string): boolean => RUN_OPS.some((runOp) => runOp === op);

/** The instruction a stored document holds, or undefined for an unknown op or a malformed payload. */
const parseStored = (
  doc: IVaultInstructionDocument,
): VaultInstruction | undefined =>
  isVaultInstructionOp(doc.op)
    ? toStoredInstruction(doc.op, doc.payload)
    : undefined;
const SUPERSEDED: VaultReconcileRunFailure = {
  kind: 'error',
  message: 'superseded by a rebuild',
};

/**
 * Callers must not run two at once. Attempts are never written to the DB (see
 * research.md, "試行回数は、諦めるときにだけ DB に書く").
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
    // Processed elsewhere meanwhile, e.g. superseded by a rebuild.
    if (options.retries != null) {
      await forgetFailures(options.retries, instructionId);
    }
    return 'skipped';
  }

  if (!isVaultInstructionOp(doc.op)) {
    return abandon(doc, unknownOpReason(doc.op), options);
  }
  const stored = toStoredInstruction(doc.op, doc.payload);
  if (stored == null) {
    return abandonMalformed(doc, options);
  }
  return processPlacementInstruction(doc, stored, options);
}

/** The ops GROWI v8.0 or earlier writes; vault-manager 2.x no longer applies them. */
const PREVIOUS_OPS: ReadonlySet<string> = new Set([
  'upsert',
  'bulk-upsert',
  'remove',
  'rename-prefix',
  'reset-all',
]);

function unknownOpReason(op: string): string {
  return PREVIOUS_OPS.has(op)
    ? `unknown op "${op}": ${CLIENT_PAIRING_EXPLANATION}`
    : `unknown op "${op}"`;
}

/**
 * Abandons an instruction whose payload lacks what its op needs: it can never
 * be applied. A run it names is failed first, so a waiter for it stops
 * waiting; failing it before the abandon is written keeps it failable on a
 * restart.
 */
async function abandonMalformed(
  doc: IVaultInstructionDocument,
  options: ProcessInstructionOptions,
): Promise<'abandoned' | 'aborted'> {
  const lastError = `the payload of op "${doc.op}" lacks what the op needs`;
  const { runId } = doc.payload;
  if (isRunOp(doc.op) && typeof runId === 'string') {
    const failed = await retryDatabaseStep(
      () => failRun({ runId }, { kind: 'error', message: lastError }),
      { instructionId: String(doc._id), action: 'failRun' },
      options,
    );
    if (failed.status !== 'succeeded') {
      return 'aborted';
    }
  }
  return abandon(doc, lastError, options);
}

/**
 * Applies one placement instruction, or one step of a reconcile or rebuild,
 * and never gives up on it (research.md P5): a failure is counted and the
 * instruction is requeued after a wait, so the other instructions and a
 * rebuild go on meanwhile. Only a failure to record a namespace's state after
 * its ref moved is retried in place, as nothing else may write there first.
 */
async function processPlacementInstruction(
  doc: IVaultInstructionDocument,
  instruction: VaultInstruction,
  options: ProcessInstructionOptions,
): Promise<InstructionOutcome> {
  const instructionId = String(doc._id);
  const retries = options.retries ?? createInstructionRetries();
  const result = await applyCompletingRecordingInPlace(
    () => applyPlacementInstruction(doc, instruction),
    { instructionId, op: instruction.op },
    options,
  );
  switch (result.status) {
    case 'aborted':
      return 'aborted';
    case 'failed': {
      const failures = await countFailure(
        retries,
        instructionId,
        instruction.op,
        result.error,
      );
      return { kind: 'requeue', delayMs: requeueDelayMs(failures) };
    }
    case 'succeeded':
      await forgetFailures(retries, instructionId);
      return result.value.kind === 'continue'
        ? REQUEUE_NOW
        : recordProcessed(doc, options);
  }
}

/** While a rebuild is required, nothing is placed: the rebuild places every page (design.md VaultFormatGate). */
async function applyPlacementInstruction(
  doc: IVaultInstructionDocument,
  instruction: VaultInstruction,
): Promise<StepResult> {
  const rebuildRequired = readFormatState().kind === 'rebuild-required';
  switch (instruction.op) {
    case 'place-pages':
      if (!rebuildRequired) {
        await placePages(instruction.payload.pageIds);
      }
      return FINISHED;
    case 'reconcile':
      if (rebuildRequired) {
        // Ends the run, so whoever waits for it does not wait forever.
        await failRun(instruction, { kind: 'rebuild-required' });
        return FINISHED;
      }
      return runReconcileStep(instruction.payload);
    case 'rebuild':
      await supersedeEarlierInstructions(doc.issuedAt, instruction);
      return runRebuildStep(instruction.payload);
  }
}

/**
 * Marks every instruction issued before the rebuild processed, as the rebuild
 * places every page again. A run they drive is failed first: a run left
 * running would hold a manual-reconcile slot forever, and a waiter for it
 * would never return; failing it before the instructions are marked keeps it
 * failable on a retry.
 */
async function supersedeEarlierInstructions(
  issuedAt: Date,
  rebuild: Extract<VaultInstruction, { op: 'rebuild' }>,
): Promise<void> {
  const earlier = await VaultInstructionModel.findUnprocessedBefore(
    issuedAt,
    RUN_OPS,
  );
  for (const doc of earlier) {
    const stored = parseStored(doc);
    if (
      stored == null ||
      (stored.op !== 'reconcile' && stored.op !== 'rebuild') ||
      // Writing an instruction is retried, so the same rebuild may be stored twice.
      stored.payload.runId === rebuild.payload.runId
    ) {
      continue;
    }
    // biome-ignore lint/performance/noAwaitInLoops: few instructions, one run each
    await failRun(stored, SUPERSEDED);
  }
  await VaultInstructionModel.supersedeUnprocessedBefore(issuedAt);
}

type PlacementAttempt<T> =
  | { readonly status: 'succeeded'; readonly value: T }
  | { readonly status: 'failed'; readonly error: unknown }
  | { readonly status: 'aborted' };

/**
 * Runs `apply` once. When it throws NamespaceStateNotRecordedError, records
 * those namespaces' state and runs `apply` again, in place, until both
 * succeed: a requeued rerun would find no tree change in a namespace whose
 * ref already moved and leave its state stale, and completing the recording
 * alone would leave the other namespaces and the narrowing undone (rerunning
 * is idempotent). Any other failure is returned to be requeued.
 */
async function applyCompletingRecordingInPlace<T>(
  apply: () => Promise<T>,
  context: { readonly instructionId: string; readonly op: VaultInstructionOp },
  options: ProcessInstructionOptions,
): Promise<PlacementAttempt<T>> {
  let completeRecording: (() => Promise<void>) | null = null;
  const result = await retryWithBackoff(
    async (): Promise<PlacementAttempt<T>> => {
      if (completeRecording != null) {
        await completeRecording();
        completeRecording = null;
      }
      try {
        return { status: 'succeeded', value: await apply() };
      } catch (error) {
        if (
          error instanceof VaultNamespaceBuilder.NamespaceStateNotRecordedError
        ) {
          completeRecording = error.completeRecording;
          throw error;
        }
        return { status: 'failed', error };
      }
    },
    {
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
        logRetryFailure(logger, shouldReportRetry(attempt), payload, {
          reported:
            'vault-instruction-processor: recording a namespace state failed; retrying in place until it succeeds',
          quiet:
            'vault-instruction-processor: recording a namespace state failed',
        });
      },
    },
  );
  return result.status === 'succeeded' ? result.value : { status: 'aborted' };
}

/** Counts and reports the failure (instruction-retry-state), logs it, and returns the count. */
async function countFailure(
  retries: InstructionRetries,
  instructionId: string,
  op: VaultInstructionOp,
  error: unknown,
): Promise<number> {
  const retry = await recordFailure(
    retries,
    instructionId,
    op,
    errorMessage(error),
  );
  const payload = {
    instructionId,
    op,
    attempt: retry.attempts,
    error: retry.lastError,
    err: error,
  };
  if (error instanceof VaultNamespaceBuilder.NamespaceChangeConflictError) {
    // The plan never lets a file and a folder of one name meet (research.md
    // P21), so git holds a file the placement list does not know of: a bug.
    logger.error(
      payload,
      'vault-instruction-processor: git holds a file the placement list does not know of; requeueing the instruction',
    );
  } else {
    logRetryFailure(logger, shouldReportRetry(retry.attempts), payload, {
      reported:
        'vault-instruction-processor: instruction failed; requeueing it until it succeeds',
      quiet: 'vault-instruction-processor: instruction failed',
    });
  }
  return retry.attempts;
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
      logRetryFailure(logger, shouldReportRetry(attempt), payload, {
        reported:
          'vault-instruction-processor: database step failed; retrying until it succeeds',
        quiet: 'vault-instruction-processor: database step failed',
      });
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
  lastError: string,
  options: ProcessInstructionOptions,
): Promise<'abandoned' | 'aborted'> {
  const instructionId = String(doc._id);
  const recorded = await retryDatabaseStep(
    () => doc.markAbandoned(lastError),
    { instructionId, action: 'markAbandoned' },
    options,
  );
  if (recorded.status !== 'succeeded') {
    return 'aborted';
  }
  logger.error(
    { instructionId, op: doc.op, attempts: 0, lastError },
    'vault-instruction-processor: instruction abandoned',
  );
  return 'abandoned';
}
