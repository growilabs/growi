/**
 * VaultInstructionWatcher
 *
 * Receives vault_instructions inserts through a MongoDB change stream and
 * hands them, one at a time and in the order they were issued, to
 * processInstruction. Retrying, abandoning and recording an instruction's
 * outcome belong to the processor; this module owns the connection, the
 * startup drain and the order.
 */

import { loggerFactory } from '@growi/logger';

import {
  type ResumeToken,
  type VaultChangeStream,
  VaultInstructionModel,
  type WatchInsertsStart,
} from '../models/vault-instruction.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import {
  type InstructionOutcome,
  type ProcessInstructionOptions,
  processInstruction,
} from './vault-instruction-processor.js';

const logger = loggerFactory('growi:vault-manager:vault-instruction-watcher');

export interface VaultInstructionWatcher {
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface VaultInstructionWatcherOptions {
  /** Wait between retries, passed to processInstruction; real waiting when omitted. */
  readonly sleep?: ProcessInstructionOptions['sleep'];
}

type InsertEvent = {
  readonly _id?: ResumeToken;
  readonly documentKey?: { readonly _id?: unknown };
};

type DrainCounts = { processed: number; abandoned: number };

// Instructions that failed under the previous version; see design.md "Migration Strategy".
async function abandonLegacyFailures(): Promise<number> {
  const count = await VaultInstructionModel.abandonLegacyFailures();
  if (count > 0) {
    logger.error(
      { count },
      'vault-instruction-watcher: abandoned instructions that failed before this version; they will not be replayed',
    );
  }
  return count;
}

/**
 * Creates a VaultInstructionWatcher instance.
 * Call `start()` to begin watching and `stop()` to shut down gracefully.
 */
export function createVaultInstructionWatcher(
  options: VaultInstructionWatcherOptions = {},
): VaultInstructionWatcher {
  let changeStream: VaultChangeStream | null = null;
  let controller = new AbortController();
  // IDs delivered while the drain runs, in arrival order; null once it is over.
  let arrivedDuringDrain: string[] | null = null;
  let pipeline: Promise<void> = Promise.resolve();

  async function runInstruction(
    instructionId: string,
  ): Promise<InstructionOutcome> {
    if (controller.signal.aborted) {
      return 'aborted';
    }
    const outcome = await processInstruction(instructionId, {
      signal: controller.signal,
      sleep: options.sleep,
    });
    if (outcome === 'aborted') {
      // Nothing after an aborted instruction may run before it does.
      controller.abort();
    }
    return outcome;
  }

  /** Returns false once an instruction was aborted. */
  async function processInOrder(
    instructionIds: Iterable<string>,
    counts: DrainCounts,
  ): Promise<boolean> {
    for (const instructionId of instructionIds) {
      // biome-ignore lint/performance/noAwaitInLoops: instructions are applied one at a time, in order
      const outcome = await runInstruction(instructionId);
      if (outcome === 'aborted') {
        return false;
      }
      if (outcome !== 'skipped') {
        counts[outcome] += 1;
      }
    }
    return true;
  }

  async function unprocessedInstructionIds(): Promise<string[]> {
    // Read up front: retries can outlast the server's idle cursor timeout.
    const docs = await VaultInstructionModel.drainCursor()
      .select({ _id: 1 })
      .lean<{ _id: unknown }[]>();
    return docs.map((doc) => String(doc._id));
  }

  /** IDs delivered during the drain; ends the drain once none are left. */
  function* takeArrivedDuringDrain(): Generator<string> {
    for (;;) {
      const next = arrivedDuringDrain?.shift();
      if (next == null) {
        // Same tick as the empty check: later events go to the pipeline, after these.
        arrivedDuringDrain = null;
        return;
      }
      yield next;
    }
  }

  async function drain(): Promise<void> {
    const startedAt = Date.now();
    const counts: DrainCounts = { processed: 0, abandoned: 0 };
    const legacyFailuresAbandoned = await abandonLegacyFailures();
    const completed =
      (await processInOrder(await unprocessedInstructionIds(), counts)) &&
      (await processInOrder(takeArrivedDuringDrain(), counts));
    arrivedDuringDrain = null;
    logger.info(
      {
        ...counts,
        legacyFailuresAbandoned,
        aborted: !completed,
        durationMs: Date.now() - startedAt,
      },
      'vault-instruction-watcher: drain complete',
    );
  }

  async function processChangeEvent(
    instructionId: string,
    resumeToken: ResumeToken | undefined,
  ): Promise<void> {
    const outcome = await runInstruction(instructionId);
    if (outcome !== 'aborted' && resumeToken != null) {
      await VaultSyncStateModel.saveResumeToken(resumeToken);
    }
  }

  function attachChangeStreamListener(stream: VaultChangeStream): void {
    stream.on('change', (event: InsertEvent) => {
      const instructionId = event.documentKey?._id;
      if (controller.signal.aborted || instructionId == null) {
        return;
      }
      if (arrivedDuringDrain != null) {
        arrivedDuringDrain.push(String(instructionId));
        return;
      }
      // One instruction at a time is required for correctness, not just order:
      // commitAndUpdateRef reads the parent and moves the ref without a
      // compare-and-swap, so two concurrent writes to a namespace lose one.
      pipeline = pipeline
        .then(() => processChangeEvent(String(instructionId), event._id))
        .catch((err: unknown) => {
          logger.error(
            { err: err instanceof Error ? err.message : String(err) },
            'vault-instruction-watcher: change event processing error',
          );
        });
    });

    stream.on('error', (err: Error) => {
      // Do not throw here — the error listener must not propagate synchronously.
      logger.error(
        { changeStreamError: err.message },
        'vault-instruction-watcher: change stream error',
      );
    });
  }

  /** Without a saved resume token, starts from a time taken before the drain. */
  async function watchStart(): Promise<WatchInsertsStart> {
    const resumeToken = (await VaultSyncStateModel.getSingleton())?.resumeToken;
    if (resumeToken != null) {
      return { resumeToken };
    }
    return {
      startAtOperationTime: await VaultInstructionModel.currentOperationTime(),
    };
  }

  async function connect(): Promise<void> {
    const start = await watchStart();
    arrivedDuringDrain = [];
    changeStream = VaultInstructionModel.watchInserts(start);
    attachChangeStreamListener(changeStream);
    await drain();
  }

  return {
    async start(): Promise<void> {
      controller = new AbortController();
      const connecting = connect();
      pipeline = connecting.catch(() => {
        // start() reports this failure; stop() must not report it again.
      });
      await connecting;
    },

    async stop(): Promise<void> {
      controller.abort();
      await pipeline;
      if (changeStream != null) {
        await changeStream.close();
        changeStream = null;
      }
    },
  };
}
