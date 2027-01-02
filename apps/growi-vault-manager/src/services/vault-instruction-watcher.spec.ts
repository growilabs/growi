/**
 * Unit tests for what VaultInstructionWatcher itself decides: where the
 * change stream starts, which instruction IDs reach processInstruction and in
 * what order, when a resume token is saved, and how stopping ends the work.
 *
 * Applying, retrying and recording an instruction belong to the processor,
 * which is replaced here; vault-instruction-watcher.integ.ts runs the real one.
 */

import { EventEmitter } from 'node:events';
import type { Logger } from '@growi/logger';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockProxy } from 'vitest-mock-extended';

import type {
  InstructionOutcome,
  processInstruction,
} from './vault-instruction-processor.js';
import {
  createVaultInstructionWatcher,
  type VaultInstructionWatcher,
} from './vault-instruction-watcher.js';

class FakeChangeStream extends EventEmitter {
  closed = false;

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}

const mocks = vi.hoisted(() => ({
  pendingIds: [] as string[],
  readPending: vi.fn<() => Promise<{ _id: string }[]>>(),
  abandonLegacyFailures: vi.fn<() => Promise<number>>(),
  watchInserts: vi.fn(),
  currentOperationTime: vi.fn(),
  getSingleton: vi.fn(),
  saveResumeToken: vi.fn(),
  processInstruction: vi.fn<typeof processInstruction>(),
}));

vi.mock('../models/vault-instruction.js', () => ({
  VaultInstructionModel: {
    drainCursor: () => ({ select: () => ({ lean: mocks.readPending }) }),
    abandonLegacyFailures: mocks.abandonLegacyFailures,
    watchInserts: mocks.watchInserts,
    currentOperationTime: mocks.currentOperationTime,
  },
}));

vi.mock('../models/vault-sync-state.js', () => ({
  VaultSyncStateModel: {
    getSingleton: mocks.getSingleton,
    saveResumeToken: mocks.saveResumeToken,
  },
}));

vi.mock('./vault-instruction-processor.js', () => ({
  processInstruction: mocks.processInstruction,
}));

const loggers: { watcher?: MockProxy<Logger> } = vi.hoisted(() => ({}));

vi.mock('@growi/logger', async () => {
  const { mock } = await import('vitest-mock-extended');
  const watcher = mock<Logger>();
  loggers.watcher = watcher;
  return { loggerFactory: (): Logger => watcher };
});

function watcherLogger(): MockProxy<Logger> {
  if (loggers.watcher == null) {
    throw new Error('the watcher logger was never created');
  }
  return loggers.watcher;
}

let stream: FakeChangeStream;

function processWith(impl: typeof processInstruction): void {
  mocks.processInstruction.mockImplementation(impl);
}

function processedIds(): string[] {
  return mocks.processInstruction.mock.calls.map(([id]) => id);
}

function deliver(instructionId: string, resumeToken: object = {}): void {
  stream.emit('change', {
    _id: resumeToken,
    documentKey: { _id: instructionId },
  });
}

/** Lets every already-settled promise continuation run. */
function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

function untilAborted(signal: AbortSignal): Promise<InstructionOutcome> {
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve('aborted'), { once: true });
  });
}

type Gate = { readonly opened: Promise<void>; readonly open: () => void };

function gate(): Gate {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

const DRAIN_COMPLETE = 'vault-instruction-watcher: drain complete';

function drainSummaries(): unknown[][] {
  return watcherLogger().info.mock.calls.filter(
    ([, message]) => message === DRAIN_COMPLETE,
  );
}

/** start(), then waits until the instructions it found pending have been processed. */
async function startAndDrain(watcher: VaultInstructionWatcher): Promise<void> {
  const summariesBefore = drainSummaries().length;
  await watcher.start();
  await vi.waitFor(() =>
    expect(drainSummaries()).toHaveLength(summariesBefore + 1),
  );
}

/** Whether the promise has settled once every pending continuation has run. */
async function settledBy<T>(promise: Promise<T>): Promise<boolean> {
  const marker = Symbol('pending');
  const winner = await Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    settle().then(() => marker),
  ]);
  return winner !== marker;
}

describe('VaultInstructionWatcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    watcherLogger().info.mockClear();
    watcherLogger().error.mockClear();
    stream = new FakeChangeStream();
    mocks.pendingIds = [];
    mocks.readPending.mockImplementation(() =>
      Promise.resolve(mocks.pendingIds.map((_id) => ({ _id }))),
    );
    mocks.abandonLegacyFailures.mockResolvedValue(0);
    mocks.watchInserts.mockReturnValue(stream);
    mocks.getSingleton.mockResolvedValue(null);
    mocks.saveResumeToken.mockResolvedValue(undefined);
    processWith(() => Promise.resolve('processed'));
  });

  describe('where the change stream starts', () => {
    it('resumes after the saved resume token', async () => {
      const resumeToken = { _data: 'saved' };
      mocks.getSingleton.mockResolvedValue({ resumeToken });

      await startAndDrain(createVaultInstructionWatcher());

      expect(mocks.watchInserts).toHaveBeenCalledWith({ resumeToken });
    });

    it('starts from an operation time read before the drain when no resume token is saved', async () => {
      const startAtOperationTime = { t: 1, i: 1 };
      mocks.currentOperationTime.mockResolvedValue(startAtOperationTime);

      await startAndDrain(createVaultInstructionWatcher());

      expect(mocks.watchInserts).toHaveBeenCalledWith({ startAtOperationTime });
      expect(
        mocks.currentOperationTime.mock.invocationCallOrder[0],
      ).toBeLessThan(mocks.readPending.mock.invocationCallOrder[0]);
    });

    it('rejects start() when the unprocessed instructions cannot be read, and stop() still resolves', async () => {
      mocks.readPending.mockRejectedValue(new Error('database unavailable'));
      const watcher = createVaultInstructionWatcher();

      await expect(watcher.start()).rejects.toMatchObject({
        message: 'database unavailable',
      });
      await expect(watcher.stop()).resolves.toBeUndefined();
    });
  });

  describe('processing the instructions found pending at startup', () => {
    it('lets start() resolve before the first of them has been processed, and logs the drain summary only once they have', async () => {
      mocks.pendingIds = ['held', 'next'];
      const heldMayFinish = gate();
      processWith(async (id) => {
        if (id === 'held') {
          await heldMayFinish.opened;
        }
        return 'processed';
      });
      const watcher = createVaultInstructionWatcher();

      const starting = watcher.start();
      await vi.waitFor(() => expect(processedIds()).toEqual(['held']));

      expect(await settledBy(starting)).toBe(true);
      await expect(starting).resolves.toBeUndefined();
      expect(drainSummaries()).toEqual([]);

      heldMayFinish.open();
      await vi.waitFor(() => expect(drainSummaries()).toHaveLength(1));
      expect(processedIds()).toEqual(['held', 'next']);
      expect(drainSummaries()[0][0]).toMatchObject({ processed: 2 });
    });

    it('stop() aborts them, resolves only after the one in progress has returned, and closes the stream', async () => {
      mocks.pendingIds = ['in-progress', 'never'];
      const abortedMayReturn = gate();
      processWith(async (_id, { signal }) => {
        await untilAborted(signal);
        await abortedMayReturn.opened;
        return 'aborted';
      });
      const watcher = createVaultInstructionWatcher();
      await watcher.start();
      await vi.waitFor(() => expect(processedIds()).toEqual(['in-progress']));

      const stopping = watcher.stop();
      expect(await settledBy(stopping)).toBe(false);
      expect(stream.closed).toBe(false);

      abortedMayReturn.open();
      await stopping;
      expect(stream.closed).toBe(true);
      expect(processedIds()).toEqual(['in-progress']);
    });
  });

  describe('instructions that failed before this version', () => {
    const LEGACY_MESSAGE =
      'vault-instruction-watcher: abandoned instructions that failed before this version; they will not be replayed';

    it('logs one error with the count when some were abandoned', async () => {
      mocks.abandonLegacyFailures.mockResolvedValue(3);

      await startAndDrain(createVaultInstructionWatcher());

      const errorCalls = watcherLogger().error.mock.calls;
      expect(errorCalls).toHaveLength(1);
      expect(errorCalls[0]).toEqual([
        expect.objectContaining({ count: 3 }),
        LEGACY_MESSAGE,
      ]);
    });

    it('logs no error when none were abandoned', async () => {
      await startAndDrain(createVaultInstructionWatcher());

      expect(watcherLogger().error).not.toHaveBeenCalled();
    });

    it('replays no unprocessed instruction until the earlier failures have been abandoned', async () => {
      let finishAbandoning: (count: number) => void = () => {};
      mocks.abandonLegacyFailures.mockReturnValue(
        new Promise<number>((resolve) => {
          finishAbandoning = resolve;
        }),
      );
      mocks.pendingIds = ['p1'];

      const starting = createVaultInstructionWatcher().start();
      await settle();
      expect(processedIds()).toEqual([]);

      finishAbandoning(0);
      await starting;

      await vi.waitFor(() => expect(processedIds()).toEqual(['p1']));
    });

    it('rejects start() when abandoning them fails, and stop() still resolves', async () => {
      mocks.abandonLegacyFailures.mockRejectedValue(new Error('write failed'));
      mocks.pendingIds = ['p1'];
      const watcher = createVaultInstructionWatcher();

      await expect(watcher.start()).rejects.toMatchObject({
        message: 'write failed',
      });
      await expect(watcher.stop()).resolves.toBeUndefined();
      expect(mocks.processInstruction).not.toHaveBeenCalled();
    });

    it('reports the count in the drain summary apart from the abandoned count', async () => {
      mocks.abandonLegacyFailures.mockResolvedValue(2);
      mocks.pendingIds = ['a1'];
      processWith(() => Promise.resolve('abandoned'));

      await startAndDrain(createVaultInstructionWatcher());

      expect(watcherLogger().info).toHaveBeenCalledWith(
        expect.objectContaining({ abandoned: 1, legacyFailuresAbandoned: 2 }),
        'vault-instruction-watcher: drain complete',
      );
    });
  });

  describe('order', () => {
    it('processes the unprocessed instructions, then those delivered during the drain, then later ones', async () => {
      mocks.pendingIds = ['pending-1', 'pending-2'];
      processWith((id) => {
        if (id === 'pending-1') {
          deliver('during-drain-1');
          deliver('during-drain-2');
        }
        return Promise.resolve('processed');
      });
      const watcher = createVaultInstructionWatcher();

      await startAndDrain(watcher);
      deliver('after-drain');
      await vi.waitFor(() => expect(processedIds()).toHaveLength(5));

      expect(processedIds()).toEqual([
        'pending-1',
        'pending-2',
        'during-drain-1',
        'during-drain-2',
        'after-drain',
      ]);
    });

    it('processes one instruction at a time, in order, while start() has already resolved', async () => {
      mocks.pendingIds = ['pending-1', 'pending-2'];
      const firstMayFinish = gate();
      let inProgress = 0;
      let mostAtOnce = 0;
      processWith(async (id) => {
        inProgress += 1;
        mostAtOnce = Math.max(mostAtOnce, inProgress);
        if (id === 'pending-1') {
          await firstMayFinish.opened;
        }
        inProgress -= 1;
        return 'processed';
      });
      const watcher = createVaultInstructionWatcher();

      await watcher.start();
      deliver('during-drain');
      await settle();
      expect(processedIds()).toEqual(['pending-1']);

      firstMayFinish.open();
      await vi.waitFor(() => expect(drainSummaries()).toHaveLength(1));
      deliver('after-drain');
      await vi.waitFor(() => expect(processedIds()).toHaveLength(4));

      expect(processedIds()).toEqual([
        'pending-1',
        'pending-2',
        'during-drain',
        'after-drain',
      ]);
      expect(mostAtOnce).toBe(1);
    });

    it('does not start a delivered instruction before the previous one has finished', async () => {
      let finishFirst: (outcome: InstructionOutcome) => void = () => {};
      processWith((id) =>
        id === 'first'
          ? new Promise((resolve) => {
              finishFirst = resolve;
            })
          : Promise.resolve('processed'),
      );
      const watcher = createVaultInstructionWatcher();
      await startAndDrain(watcher);

      deliver('first');
      deliver('second');
      await settle();
      expect(processedIds()).toEqual(['first']);

      finishFirst('abandoned');
      await vi.waitFor(() =>
        expect(processedIds()).toEqual(['first', 'second']),
      );
    });

    it('passes the sleep it was created with to processInstruction', async () => {
      const sleep = (): Promise<void> => Promise.resolve();
      mocks.pendingIds = ['pending'];

      await startAndDrain(createVaultInstructionWatcher({ sleep }));

      expect(mocks.processInstruction).toHaveBeenCalledWith(
        'pending',
        expect.objectContaining({ sleep }),
      );
    });
  });

  describe('resume token', () => {
    it.each<InstructionOutcome>([
      'processed',
      'skipped',
      'abandoned',
    ])('saves the token of a delivered instruction once processing returned %s', async (outcome) => {
      processWith(() => Promise.resolve(outcome));
      const resumeToken = { _data: 'delivered' };
      await startAndDrain(createVaultInstructionWatcher());

      deliver('delivered', resumeToken);

      await vi.waitFor(() =>
        expect(mocks.saveResumeToken).toHaveBeenCalledWith(resumeToken),
      );
    });

    it('does not save the token of a delivered instruction whose processing was aborted', async () => {
      processWith(() => Promise.resolve('aborted'));
      await startAndDrain(createVaultInstructionWatcher());

      deliver('delivered', { _data: 'delivered' });
      await vi.waitFor(() => expect(processedIds()).toEqual(['delivered']));
      await settle();

      expect(mocks.saveResumeToken).not.toHaveBeenCalled();
    });

    it('does not save the tokens of instructions delivered during the drain', async () => {
      mocks.pendingIds = ['pending'];
      processWith((id) => {
        if (id === 'pending') {
          deliver('during-drain', { _data: 'during-drain' });
        }
        return Promise.resolve('processed');
      });

      await startAndDrain(createVaultInstructionWatcher());

      expect(processedIds()).toEqual(['pending', 'during-drain']);
      expect(mocks.saveResumeToken).not.toHaveBeenCalled();
    });

    it('keeps going after saving a token fails', async () => {
      mocks.saveResumeToken.mockRejectedValueOnce(new Error('write failed'));
      await startAndDrain(createVaultInstructionWatcher());

      deliver('first');
      deliver('second');

      await vi.waitFor(() =>
        expect(processedIds()).toEqual(['first', 'second']),
      );
    });
  });

  describe('stopping', () => {
    it('processes nothing after the drain reaches an aborted instruction', async () => {
      mocks.pendingIds = ['aborted', 'pending'];
      processWith((id) => {
        if (id === 'aborted') {
          deliver('during-drain');
          return Promise.resolve('aborted');
        }
        return Promise.resolve('processed');
      });
      const watcher = createVaultInstructionWatcher();

      await startAndDrain(watcher);
      deliver('after-drain');
      await settle();

      expect(processedIds()).toEqual(['aborted']);
    });

    it('processes no delivered instruction after one was aborted', async () => {
      processWith((id) =>
        Promise.resolve(id === 'aborted' ? 'aborted' : 'processed'),
      );
      await startAndDrain(createVaultInstructionWatcher());

      deliver('aborted');
      deliver('later');
      await vi.waitFor(() => expect(processedIds()).toContain('aborted'));
      await settle();

      expect(processedIds()).toEqual(['aborted']);
    });

    it('stop() aborts the instruction in progress, waits for it and closes the stream', async () => {
      processWith((_id, { signal }) => untilAborted(signal));
      const watcher = createVaultInstructionWatcher();
      await startAndDrain(watcher);
      deliver('in-progress');
      await vi.waitFor(() => expect(processedIds()).toEqual(['in-progress']));

      await watcher.stop();

      expect(stream.closed).toBe(true);
      deliver('after-stop');
      await settle();
      expect(processedIds()).toEqual(['in-progress']);
    });

    it('works again after stop() with a signal that is not aborted', async () => {
      const watcher = createVaultInstructionWatcher();
      await startAndDrain(watcher);
      await watcher.stop();
      stream = new FakeChangeStream();
      mocks.watchInserts.mockReturnValue(stream);
      const signals: AbortSignal[] = [];
      processWith((_id, { signal }) => {
        signals.push(signal);
        return Promise.resolve('processed');
      });

      await startAndDrain(watcher);
      deliver('after-restart');

      await vi.waitFor(() => expect(signals).toHaveLength(1));
      expect(signals[0].aborted).toBe(false);
    });
  });

  describe('drain summary log', () => {
    it('counts the instructions the drain processed and abandoned', async () => {
      mocks.pendingIds = ['p1', 'a1', 's1', 'p2'];
      const outcomes: Record<string, InstructionOutcome> = {
        p1: 'processed',
        a1: 'abandoned',
        s1: 'skipped',
        p2: 'processed',
      };
      processWith((id) => Promise.resolve(outcomes[id]));

      await startAndDrain(createVaultInstructionWatcher());

      expect(watcherLogger().info).toHaveBeenCalledWith(
        expect.objectContaining({ processed: 2, abandoned: 1, aborted: false }),
        'vault-instruction-watcher: drain complete',
      );
    });

    it('reports a drain that ended because an instruction was aborted', async () => {
      mocks.pendingIds = ['p1', 'x1'];
      processWith((id) =>
        Promise.resolve(id === 'p1' ? 'processed' : 'aborted'),
      );

      await startAndDrain(createVaultInstructionWatcher());

      expect(watcherLogger().info).toHaveBeenCalledWith(
        expect.objectContaining({ processed: 1, abandoned: 0, aborted: true }),
        'vault-instruction-watcher: drain complete',
      );
    });
  });

  describe('requeueing', () => {
    const REQUEUE_DELAY_MS = 1_000;

    /** Answers a requeue on its first call for `id`, then the given outcome. */
    function requeueOnceThen(
      id: string,
      delayMs: number,
      then: InstructionOutcome = 'processed',
    ): void {
      let requeued = false;
      processWith((current) => {
        if (current === id && !requeued) {
          requeued = true;
          return Promise.resolve({ kind: 'requeue', delayMs });
        }
        return Promise.resolve(then);
      });
    }

    /** A sleep that holds the requeue wait until opened or aborted, and passes any other wait. */
    function heldRequeueWait(): {
      readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
      readonly waits: number[];
      readonly release: () => void;
    } {
      const released = gate();
      const waits: number[] = [];
      const sleep = (ms: number, signal: AbortSignal): Promise<void> => {
        waits.push(ms);
        if (ms !== REQUEUE_DELAY_MS) {
          return Promise.resolve();
        }
        return Promise.race([released.opened, untilAborted(signal)]).then(
          () => undefined,
        );
      };
      return { sleep, waits, release: released.open };
    }

    it('puts an instruction requeued at once behind the instructions already queued', async () => {
      mocks.pendingIds = ['step', 'other'];
      requeueOnceThen('step', 0);

      await startAndDrain(createVaultInstructionWatcher());

      await vi.waitFor(() =>
        expect(processedIds()).toEqual(['step', 'other', 'step']),
      );
    });

    it('waits before putting a failed instruction back, while later instructions are processed', async () => {
      mocks.pendingIds = ['failing', 'next'];
      requeueOnceThen('failing', REQUEUE_DELAY_MS);
      const { sleep, waits, release } = heldRequeueWait();
      const watcher = createVaultInstructionWatcher({ sleep });

      await startAndDrain(watcher);
      deliver('later');
      await vi.waitFor(() =>
        expect(processedIds()).toEqual(['failing', 'next', 'later']),
      );
      expect(waits).toEqual([REQUEUE_DELAY_MS]);

      release();
      await vi.waitFor(() =>
        expect(processedIds()).toEqual(['failing', 'next', 'later', 'failing']),
      );
      await watcher.stop();
    });

    it('skips another delivery of an instruction waiting to be put back', async () => {
      mocks.pendingIds = ['failing'];
      requeueOnceThen('failing', REQUEUE_DELAY_MS);
      const { sleep, release } = heldRequeueWait();
      const watcher = createVaultInstructionWatcher({ sleep });

      await startAndDrain(watcher);
      deliver('failing');
      deliver('marker');
      await vi.waitFor(() =>
        expect(processedIds()).toEqual(['failing', 'marker']),
      );

      release();
      await vi.waitFor(() =>
        expect(processedIds()).toEqual(['failing', 'marker', 'failing']),
      );
      await watcher.stop();
    });

    it('puts nothing back once stopped, and processes it again on the next start', async () => {
      mocks.pendingIds = ['failing'];
      requeueOnceThen('failing', REQUEUE_DELAY_MS);
      const { sleep } = heldRequeueWait();
      const watcher = createVaultInstructionWatcher({ sleep });

      await startAndDrain(watcher);
      await watcher.stop();
      await settle();
      expect(processedIds()).toEqual(['failing']);

      stream = new FakeChangeStream();
      mocks.watchInserts.mockReturnValue(stream);
      await startAndDrain(watcher);
      expect(processedIds()).toEqual(['failing', 'failing']);
      await watcher.stop();
    });

    it('counts the requeued instructions in the drain summary', async () => {
      mocks.pendingIds = ['step', 'done'];
      requeueOnceThen('step', 0);

      await startAndDrain(createVaultInstructionWatcher());

      expect(watcherLogger().info).toHaveBeenCalledWith(
        expect.objectContaining({ processed: 1, requeued: 1 }),
        'vault-instruction-watcher: drain complete',
      );
    });
  });
});
