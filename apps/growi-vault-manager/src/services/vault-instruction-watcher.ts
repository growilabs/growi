/**
 * VaultInstructionWatcher
 *
 * Receives vault_instructions inserts through a MongoDB change stream and
 * hands them, one at a time and in the order they were issued, to
 * processInstruction. Retrying, abandoning and recording an instruction's
 * outcome belong to the processor; this module owns the connection, the
 * startup drain, the order, putting a requeued instruction back at the tail,
 * and reconnecting after the stream breaks.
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
  shouldReportRetry,
  UNBOUNDED_RETRY_SCHEDULE,
} from './instruction-failure-policy.js';
import {
  createInstructionRetries,
  type InstructionRetries,
} from './instruction-retry-state.js';
import { retryWithBackoff, sleepUnlessAborted } from './retry-with-backoff.js';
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
  /** Wait between retries and reconnect attempts; real waiting when omitted. */
  readonly sleep?: ProcessInstructionOptions['sleep'];
}

type InsertEvent = {
  readonly _id?: ResumeToken;
  readonly documentKey?: { readonly _id?: unknown };
};

type DrainCounts = { processed: number; abandoned: number; requeued: number };

/** What connect() found pending on a freshly opened connection. */
type PendingDrain = {
  readonly connection: Connection;
  readonly instructionIds: readonly string[];
  readonly legacyFailuresAbandoned: number;
  readonly startedAt: number;
};

/** One opened change stream and what the watcher has seen on it. */
type Connection = {
  readonly stream: VaultChangeStream;
  readonly openedFromResumeToken: boolean;
  readonly openedAt: number;
  // IDs delivered while this connection's drain runs, in arrival order; null once it is over.
  arrivedDuringDrain: string[] | null;
  delivered: boolean;
  broken: boolean;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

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

// Longer than the longest reconnect delay; also bounds the error logs of a stream killed periodically.
const HEALTHY_CONNECTION_MS = 5 * 60 * 1_000;

/** The wait before reconnecting after `fruitless` (>= 1) fruitless connections in a row. */
function delayBeforeReconnecting(fruitless: number): number {
  const { delaysMs } = UNBOUNDED_RETRY_SCHEDULE;
  return delaysMs[Math.min(fruitless, delaysMs.length) - 1];
}

/** `fruitless`: connections in a row, this one included, that broke soon without delivering anything. */
function reportBreakage(error: Error | undefined, fruitless: number): void {
  const payload =
    error == null
      ? { fruitlessConnections: fruitless }
      : { fruitlessConnections: fruitless, changeStreamError: error.message };
  const message =
    error == null
      ? 'vault-instruction-watcher: change stream closed unexpectedly; reconnecting'
      : 'vault-instruction-watcher: change stream error; reconnecting';
  if (fruitless === 0 || shouldReportRetry(fruitless)) {
    logger.error(payload, message);
  } else {
    logger.debug(payload, message);
  }
}

function reportReconnectFailure(failure: {
  readonly attempt: number;
  readonly error: unknown;
}): void {
  const payload = {
    attempt: failure.attempt,
    error: errorMessage(failure.error),
  };
  if (shouldReportRetry(failure.attempt)) {
    logger.error(
      payload,
      'vault-instruction-watcher: reconnecting failed; retrying until it succeeds',
    );
  } else {
    logger.debug(payload, 'vault-instruction-watcher: reconnecting failed');
  }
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

/**
 * Creates a VaultInstructionWatcher instance.
 * Call `start()` to begin watching and `stop()` to shut down gracefully.
 */
export function createVaultInstructionWatcher(
  options: VaultInstructionWatcherOptions = {},
): VaultInstructionWatcher {
  // The newest stream the watcher opened and has not closed itself.
  let current: Connection | null = null;
  let fruitlessInARow = 0;
  let controller = new AbortController();
  const sleep = options.sleep ?? sleepUnlessAborted;
  let pipeline: Promise<void> = Promise.resolve();
  let retries: InstructionRetries = createInstructionRetries();
  // Requeued instructions waiting to run again. A drain or a delivery of one
  // of them is skipped, so a reconnect cannot add a second copy to the queue.
  let requeued = new Set<string>();

  // One instruction at a time is required for correctness, not just order:
  // commitAndUpdateRef reads the parent and moves the ref without a
  // compare-and-swap, so two concurrent writes to a namespace lose one.
  function enqueue(task: () => Promise<void>, failureMessage: string): void {
    pipeline = pipeline.then(task).catch((err: unknown) => {
      logger.error({ err: errorMessage(err) }, failureMessage);
    });
  }

  async function runInstruction(
    instructionId: string,
  ): Promise<InstructionOutcome> {
    if (controller.signal.aborted) {
      return 'aborted';
    }
    if (requeued.has(instructionId)) {
      return 'skipped';
    }
    const outcome = await processInstruction(instructionId, {
      signal: controller.signal,
      sleep,
      retries,
    });
    if (outcome === 'aborted') {
      // Nothing after an aborted instruction may run before it does.
      controller.abort();
    } else if (typeof outcome === 'object') {
      requeue(instructionId, outcome.delayMs);
    }
    return outcome;
  }

  /**
   * Puts the instruction back at the tail of the queue after `delayMs`, without
   * holding the queue meanwhile (research.md P5). Bound to this run's signal:
   * after stop() nothing is put back, and the next start() drains it.
   */
  function requeue(instructionId: string, delayMs: number): void {
    const { signal } = controller;
    const queue = (): void => {
      if (signal.aborted) {
        return;
      }
      enqueue(async () => {
        requeued.delete(instructionId);
        await runInstruction(instructionId);
      }, 'vault-instruction-watcher: requeued instruction processing error');
    };
    requeued.add(instructionId);
    if (delayMs === 0) {
      queue();
      return;
    }
    sleep(delayMs, signal).then(queue, (err: unknown) => {
      logger.error(
        { instructionId, err: errorMessage(err) },
        'vault-instruction-watcher: waiting to requeue an instruction failed',
      );
      queue();
    });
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
      if (typeof outcome === 'object') {
        counts.requeued += 1;
      } else if (outcome !== 'skipped') {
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
  function* takeArrivedDuringDrain(connection: Connection): Generator<string> {
    for (;;) {
      const next = connection.arrivedDuringDrain?.shift();
      if (next == null) {
        // Same tick as the empty check: later events go to the pipeline, after these.
        connection.arrivedDuringDrain = null;
        return;
      }
      yield next;
    }
  }

  /** Abandons the earlier failures and reads what is pending; its failures fail connect(). */
  async function readPending(connection: Connection): Promise<PendingDrain> {
    const startedAt = Date.now();
    const legacyFailuresAbandoned = await abandonLegacyFailures();
    const instructionIds = await unprocessedInstructionIds();
    return { connection, instructionIds, legacyFailuresAbandoned, startedAt };
  }

  /** Never rejects; start() does not wait for it (design.md, VaultInstructionWatcher). */
  async function processPending(pending: PendingDrain): Promise<void> {
    const { connection } = pending;
    const counts: DrainCounts = { processed: 0, abandoned: 0, requeued: 0 };
    try {
      const completed =
        (await processInOrder(pending.instructionIds, counts)) &&
        (await processInOrder(takeArrivedDuringDrain(connection), counts));
      logger.info(
        {
          ...counts,
          legacyFailuresAbandoned: pending.legacyFailuresAbandoned,
          aborted: !completed,
          durationMs: Date.now() - pending.startedAt,
        },
        'vault-instruction-watcher: drain complete',
      );
    } catch (err) {
      // Not expected (processInstruction does not reject); the reconnect drains again.
      onBroken(
        connection,
        new Error(
          `processing the drained instructions failed: ${errorMessage(err)}`,
        ),
      );
    } finally {
      connection.arrivedDuringDrain = null;
    }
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

  /** Whether events from this connection still count; stale and broken ones do not. */
  function isLive(connection: Connection): boolean {
    return connection === current && !connection.broken;
  }

  function onChange(connection: Connection, event: InsertEvent): void {
    const instructionId = event.documentKey?._id;
    if (
      !isLive(connection) ||
      controller.signal.aborted ||
      instructionId == null
    ) {
      return;
    }
    connection.delivered = true;
    if (connection.arrivedDuringDrain != null) {
      connection.arrivedDuringDrain.push(String(instructionId));
      return;
    }
    enqueue(
      () => processChangeEvent(String(instructionId), event._id),
      'vault-instruction-watcher: change event processing error',
    );
  }

  // 'close' without 'error' also means broken (design.md, VaultInstructionWatcher).
  function onBroken(connection: Connection, error?: Error): void {
    if (!isLive(connection)) {
      return;
    }
    connection.broken = true;
    if (controller.signal.aborted) {
      return;
    }
    const fruitful =
      connection.delivered ||
      Date.now() - connection.openedAt >= HEALTHY_CONNECTION_MS;
    fruitlessInARow = fruitful ? 0 : fruitlessInARow + 1;
    const fruitless = fruitlessInARow;
    reportBreakage(error, fruitless);
    enqueue(
      () => reconnect(connection, fruitless),
      'vault-instruction-watcher: reconnect error',
    );
  }

  function open(start: WatchInsertsStart): Connection {
    const connection: Connection = {
      stream: VaultInstructionModel.watchInserts(start),
      openedFromResumeToken: start.resumeToken != null,
      openedAt: Date.now(),
      arrivedDuringDrain: [],
      delivered: false,
      broken: false,
    };
    current = connection;
    connection.stream.on('change', (event: InsertEvent) =>
      onChange(connection, event),
    );
    // Do not throw from these listeners: they run inside the driver's emit.
    connection.stream.on('error', (err: Error) => onBroken(connection, err));
    connection.stream.on('close', () => onBroken(connection));
    return connection;
  }

  /** Stops counting the connection's events first, so this close is not a breakage. */
  async function close(connection: Connection): Promise<void> {
    if (current === connection) {
      current = null;
    }
    try {
      await connection.stream.close();
    } catch (err) {
      logger.debug(
        { err: errorMessage(err) },
        'vault-instruction-watcher: closing the change stream failed',
      );
    }
  }

  /** Opens a stream and reads what is pending; closes the stream again if that fails. */
  async function establish(): Promise<PendingDrain> {
    const connection = open(await watchStart());
    try {
      return await readPending(connection);
    } catch (err) {
      await close(connection);
      throw err;
    }
  }

  async function connect(): Promise<void> {
    await processPending(await establish());
  }

  async function reconnect(
    broken: Connection,
    fruitless: number,
  ): Promise<void> {
    // A newer connection replaced it while this reconnect waited in the pipeline.
    if (broken !== current) {
      return;
    }
    await close(broken);
    if (fruitless > 0) {
      // An abort here leaves retryWithBackoff below to return 'aborted' without connecting.
      await sleep(delayBeforeReconnecting(fruitless), controller.signal);
    }
    // Taken as unusable; see design.md "接続のつなぎ直し" and research.md's measurements.
    const discardResumeToken =
      broken.openedFromResumeToken && !broken.delivered;
    const result = await retryWithBackoff(
      async () => {
        if (discardResumeToken) {
          await VaultSyncStateModel.clearResumeToken();
        }
        await connect();
      },
      {
        schedule: UNBOUNDED_RETRY_SCHEDULE,
        signal: controller.signal,
        sleep,
        onFailure: reportReconnectFailure,
      },
    );
    logger.info(
      { attempts: result.attempts, status: result.status },
      result.status === 'succeeded' && !controller.signal.aborted
        ? 'vault-instruction-watcher: reconnected'
        : 'vault-instruction-watcher: reconnecting stopped',
    );
  }

  return {
    async start(): Promise<void> {
      controller = new AbortController();
      fruitlessInARow = 0;
      retries = createInstructionRetries();
      requeued = new Set();
      const establishing = establish();
      // start() reports a failure to establish; stop() must not report it again.
      pipeline = establishing.then(processPending, () => undefined);
      await establishing;
    },

    async stop(): Promise<void> {
      controller.abort();
      await pipeline;
      if (current != null) {
        await close(current);
      }
    },
  };
}
