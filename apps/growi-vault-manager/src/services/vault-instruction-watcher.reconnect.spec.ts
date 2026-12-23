/**
 * Unit tests for how VaultInstructionWatcher reconnects after its change
 * stream breaks: what counts as a breakage, that one breakage leads to one
 * reconnect, when the reconnect runs, how it retries and stops, and when the
 * saved resume token is discarded.
 *
 * The fake stream emits events in the orders the driver was measured to use
 * (research.md, "指示を受け取る接続のエラー"). The processor is replaced here;
 * vault-instruction-watcher.reconnect.integ.ts runs the real one.
 */

import { EventEmitter } from 'node:events';
import type { Logger } from '@growi/logger';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

  // Like the driver, 'close' is emitted once the cursor has been closed, not synchronously.
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    await Promise.resolve();
    this.emit('close');
  }

  /** The driver on an unusable resume token (measured): closed and 'close', then 'error'. */
  rejectResumeToken(error: Error): void {
    this.closed = true;
    this.emit('close');
    void Promise.resolve().then(() => this.emit('error', error));
  }

  /** The driver on a non-resumable error while streaming: 'error', then it closes itself. */
  failWhileStreaming(error: Error): void {
    this.emit('error', error);
    void this.close();
  }

  /** The driver after the server killed the cursor: 'close' only, not closed. */
  dropCursor(): void {
    this.emit('close');
  }
}

const mocks = vi.hoisted(() => ({
  pendingIds: [] as string[],
  savedToken: null as object | null,
  readPending: vi.fn<() => Promise<{ _id: string }[]>>(),
  abandonLegacyFailures: vi.fn<() => Promise<number>>(),
  watchInserts: vi.fn(),
  currentOperationTime: vi.fn(),
  getSingleton: vi.fn(),
  saveResumeToken: vi.fn(),
  clearResumeToken: vi.fn(),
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
    clearResumeToken: mocks.clearResumeToken,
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

/** Every stream the watcher opened, oldest first; `stream` is the newest. */
let streams: FakeChangeStream[];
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

const BREAKAGE_MESSAGES = [
  'vault-instruction-watcher: change stream error; reconnecting',
  'vault-instruction-watcher: change stream closed unexpectedly; reconnecting',
];
const RECONNECT_FAILED_MESSAGE =
  'vault-instruction-watcher: reconnecting failed; retrying until it succeeds';

function errorLogs(messages: readonly string[]): unknown[][] {
  return watcherLogger().error.mock.calls.filter(
    ([, message]) => typeof message === 'string' && messages.includes(message),
  );
}

/** Delivers an instruction on the newest stream and waits until it was processed. */
async function deliverAndProcess(instructionId: string): Promise<void> {
  deliver(instructionId);
  await vi.waitFor(() => expect(processedIds()).toContain(instructionId));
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

async function untilStreamsOpened(count: number): Promise<void> {
  await vi.waitFor(() => expect(streams).toHaveLength(count));
  await settle();
}

describe('VaultInstructionWatcher reconnecting after the change stream breaks', () => {
  beforeEach(() => {
    // Reset, not clear: a test's unused mockRejectedValueOnce must not leak into the next.
    vi.resetAllMocks();
    watcherLogger().info.mockClear();
    watcherLogger().error.mockClear();
    watcherLogger().debug.mockClear();
    streams = [];
    mocks.pendingIds = [];
    mocks.savedToken = null;
    mocks.readPending.mockImplementation(() =>
      Promise.resolve(mocks.pendingIds.map((_id) => ({ _id }))),
    );
    mocks.abandonLegacyFailures.mockResolvedValue(0);
    mocks.watchInserts.mockImplementation(() => {
      stream = new FakeChangeStream();
      streams.push(stream);
      return stream;
    });
    mocks.getSingleton.mockImplementation(() =>
      Promise.resolve(
        mocks.savedToken == null ? null : { resumeToken: mocks.savedToken },
      ),
    );
    mocks.saveResumeToken.mockImplementation((token: object) => {
      mocks.savedToken = token;
      return Promise.resolve();
    });
    mocks.clearResumeToken.mockImplementation(() => {
      mocks.savedToken = null;
      return Promise.resolve();
    });
    processWith(() => Promise.resolve('processed'));
  });

  // A macrotask, not a microtask: a regressed reconnect loop must fail, not starve the event loop.
  const noSleep = (): Promise<void> =>
    new Promise((resolve) => {
      setImmediate(resolve);
    });

  it('reconnects once after an error, logging the error', async () => {
    await startAndDrain(createVaultInstructionWatcher({ sleep: noSleep }));

    streams[0].emit('error', new Error('stream failed'));
    await untilStreamsOpened(2);

    expect(streams).toHaveLength(2);
    expect(errorLogs(BREAKAGE_MESSAGES)).toEqual([
      [
        expect.objectContaining({ changeStreamError: 'stream failed' }),
        'vault-instruction-watcher: change stream error; reconnecting',
      ],
    ]);
  });

  it('reconnects once after a close it did not cause', async () => {
    await startAndDrain(createVaultInstructionWatcher({ sleep: noSleep }));

    streams[0].dropCursor();
    await untilStreamsOpened(2);

    expect(streams).toHaveLength(2);
    expect(errorLogs(BREAKAGE_MESSAGES)).toEqual([
      [
        expect.anything(),
        'vault-instruction-watcher: change stream closed unexpectedly; reconnecting',
      ],
    ]);
  });

  // With an instruction in progress, both events reach the watcher before the reconnect starts.
  it.each<[string, (broken: FakeChangeStream) => void]>([
    [
      'an error is followed by a close',
      (broken) => broken.failWhileStreaming(new Error('stream failed')),
    ],
    [
      'a close is followed by an error',
      (broken) => broken.rejectResumeToken(new Error('unusable resume token')),
    ],
  ])('reconnects and logs only once when %s', async (_order, breakStream) => {
    const inProgress = gate();
    processWith(async () => {
      await inProgress.opened;
      return 'processed';
    });
    await startAndDrain(createVaultInstructionWatcher({ sleep: noSleep }));
    deliver('in-progress');
    await vi.waitFor(() => expect(processedIds()).toEqual(['in-progress']));

    breakStream(streams[0]);
    await settle();
    inProgress.open();
    await untilStreamsOpened(2);

    expect(streams).toHaveLength(2);
    expect(errorLogs(BREAKAGE_MESSAGES)).toHaveLength(1);
  });

  it('closes the broken stream and ignores what it emits afterwards', async () => {
    await startAndDrain(createVaultInstructionWatcher({ sleep: noSleep }));
    const broken = streams[0];
    broken.dropCursor();
    await untilStreamsOpened(2);

    broken.emit('change', { _id: {}, documentKey: { _id: 'stale' } });
    broken.emit('error', new Error('late error'));
    broken.dropCursor();
    await settle();

    expect(broken.closed).toBe(true);
    expect(streams).toHaveLength(2);
    expect(processedIds()).toEqual([]);
    expect(errorLogs(BREAKAGE_MESSAGES)).toHaveLength(1);
  });

  it('does not reconnect when stop() closes the stream', async () => {
    const watcher = createVaultInstructionWatcher({ sleep: noSleep });
    await startAndDrain(watcher);

    await watcher.stop();
    await settle();

    expect(streams).toHaveLength(1);
    expect(errorLogs(BREAKAGE_MESSAGES)).toEqual([]);
  });

  it('does not reconnect when the stream breaks while stop() waits for the instruction in progress', async () => {
    processWith((_id, { signal }) => untilAborted(signal));
    const watcher = createVaultInstructionWatcher({ sleep: noSleep });
    await startAndDrain(watcher);
    deliver('in-progress');
    await vi.waitFor(() => expect(processedIds()).toEqual(['in-progress']));

    const stopping = watcher.stop();
    streams[0].dropCursor();
    await stopping;
    await settle();

    expect(streams).toHaveLength(1);
    expect(streams[0].closed).toBe(true);
    expect(errorLogs(BREAKAGE_MESSAGES)).toEqual([]);
  });

  it('closes the stream of a failed attempt without treating that close as a breakage', async () => {
    await startAndDrain(createVaultInstructionWatcher({ sleep: noSleep }));
    mocks.readPending.mockRejectedValueOnce(new Error('database unavailable'));

    streams[0].dropCursor();
    await untilStreamsOpened(3);

    expect(streams).toHaveLength(3);
    expect(streams[1].closed).toBe(true);
    expect(streams[2].closed).toBe(false);
    expect(errorLogs(BREAKAGE_MESSAGES)).toHaveLength(1);
  });

  it('starts reconnecting only after the instruction in progress has finished', async () => {
    const inProgress = gate();
    processWith(async (id) => {
      if (id === 'in-progress') {
        await inProgress.opened;
      }
      return 'processed';
    });
    await startAndDrain(createVaultInstructionWatcher({ sleep: noSleep }));
    deliver('in-progress');
    await vi.waitFor(() => expect(processedIds()).toEqual(['in-progress']));

    streams[0].emit('error', new Error('stream failed'));
    await settle();
    expect(streams).toHaveLength(1);

    inProgress.open();
    await untilStreamsOpened(2);
  });

  it('processes the instructions delivered on the new stream in order', async () => {
    await startAndDrain(createVaultInstructionWatcher({ sleep: noSleep }));
    streams[0].dropCursor();
    await untilStreamsOpened(2);

    deliver('first');
    deliver('second');

    await vi.waitFor(() => expect(processedIds()).toEqual(['first', 'second']));
  });

  it('replays the instructions left unprocessed while the stream was broken', async () => {
    await startAndDrain(createVaultInstructionWatcher({ sleep: noSleep }));
    mocks.pendingIds = ['issued-while-broken'];

    streams[0].dropCursor();

    await vi.waitFor(() =>
      expect(processedIds()).toEqual(['issued-while-broken']),
    );
  });

  it('retries connecting until it succeeds, reporting attempt 1 and attempt 21 as errors', async () => {
    await startAndDrain(createVaultInstructionWatcher({ sleep: noSleep }));
    for (let failure = 0; failure < 21; failure++) {
      mocks.getSingleton.mockRejectedValueOnce(new Error('database down'));
    }

    streams[0].dropCursor();
    await untilStreamsOpened(2);

    expect(
      errorLogs([RECONNECT_FAILED_MESSAGE]).map(([payload]) => payload),
    ).toEqual([
      expect.objectContaining({ attempt: 1, error: 'database down' }),
      expect.objectContaining({ attempt: 21, error: 'database down' }),
    ]);
  });

  it('stop() during the wait between attempts resolves and no further attempt runs', async () => {
    const waiting = gate();
    const sleep = (_ms: number, signal: AbortSignal): Promise<void> => {
      waiting.open();
      return untilAborted(signal).then(() => undefined);
    };
    const watcher = createVaultInstructionWatcher({ sleep });
    await startAndDrain(watcher);
    await deliverAndProcess('delivered');
    mocks.getSingleton.mockRejectedValue(new Error('database down'));
    streams[0].dropCursor();
    await waiting.opened;
    const attemptsBeforeStop = mocks.getSingleton.mock.calls.length;

    await watcher.stop();
    await settle();

    expect(mocks.getSingleton.mock.calls).toHaveLength(attemptsBeforeStop);
    expect(streams).toHaveLength(1);
  });

  it('works again after a stop() that ended a reconnect', async () => {
    const watcher = createVaultInstructionWatcher({
      sleep: (_ms, signal) => untilAborted(signal).then(() => undefined),
    });
    await startAndDrain(watcher);
    await deliverAndProcess('delivered');
    mocks.getSingleton.mockRejectedValueOnce(new Error('database down'));
    streams[0].dropCursor();
    await vi.waitFor(() =>
      expect(errorLogs([RECONNECT_FAILED_MESSAGE])).toHaveLength(1),
    );
    await watcher.stop();

    await startAndDrain(watcher);
    deliver('after-restart');

    await vi.waitFor(() =>
      expect(processedIds()).toEqual(['delivered', 'after-restart']),
    );
  });

  it('does not reconnect again for a stream that broke during an attempt the retry has already replaced', async () => {
    await startAndDrain(createVaultInstructionWatcher({ sleep: noSleep }));
    await deliverAndProcess('delivered');
    mocks.readPending.mockImplementationOnce(() => {
      stream.emit('error', new Error('new stream failed'));
      return Promise.reject(new Error('database unavailable'));
    });

    streams[0].dropCursor();
    await untilStreamsOpened(3);
    await deliverAndProcess('after-reconnecting');

    expect(streams).toHaveLength(3);
    expect(streams.map((opened) => opened.closed)).toEqual([true, true, false]);
  });

  it('does not log a reconnect as done when stop() came during its drain', async () => {
    const readStarted = gate();
    const readMayFinish = gate();
    const watcher = createVaultInstructionWatcher({ sleep: noSleep });
    await startAndDrain(watcher);
    mocks.readPending.mockImplementationOnce(async () => {
      readStarted.open();
      await readMayFinish.opened;
      return [];
    });
    streams[0].dropCursor();
    await readStarted.opened;

    const stopping = watcher.stop();
    readMayFinish.open();
    await stopping;

    const infoMessages = watcherLogger().info.mock.calls.map(
      ([, message]) => message,
    );
    expect(infoMessages).toContain(
      'vault-instruction-watcher: reconnecting stopped',
    );
    expect(infoMessages).not.toContain(
      'vault-instruction-watcher: reconnected',
    );
  });

  describe('after connections that broke before delivering anything', () => {
    function recordingSleep(sleeps: number[]): (ms: number) => Promise<void> {
      return (ms) => {
        sleeps.push(ms);
        return noSleep();
      };
    }

    function breakageLogs(level: 'error' | 'debug'): unknown[][] {
      return watcherLogger()[level].mock.calls.filter(
        ([, message]) =>
          typeof message === 'string' && BREAKAGE_MESSAGES.includes(message),
      );
    }

    it('waits longer before each reconnect, up to 30 s, and logs the 1st and 21st breakage as errors', async () => {
      const sleeps: number[] = [];
      await startAndDrain(
        createVaultInstructionWatcher({ sleep: recordingSleep(sleeps) }),
      );

      for (let breakage = 1; breakage <= 22; breakage++) {
        streams[breakage - 1].dropCursor();
        // biome-ignore lint/performance/noAwaitInLoops: each reconnect must finish before the next stream breaks
        await untilStreamsOpened(breakage + 1);
      }

      expect(sleeps).toEqual([
        1_000,
        2_000,
        4_000,
        8_000,
        15_000,
        ...Array<number>(17).fill(30_000),
      ]);
      expect(breakageLogs('error')).toHaveLength(2);
      expect(breakageLogs('debug')).toHaveLength(20);
    });

    it('reconnects without waiting after a connection that delivered an instruction, and then starts again from the shortest wait', async () => {
      const sleeps: number[] = [];
      await startAndDrain(
        createVaultInstructionWatcher({ sleep: recordingSleep(sleeps) }),
      );
      streams[0].dropCursor();
      await untilStreamsOpened(2);
      expect(sleeps).toEqual([1_000]);

      await deliverAndProcess('delivered');
      streams[1].dropCursor();
      await untilStreamsOpened(3);
      expect(sleeps).toEqual([1_000]);

      streams[2].dropCursor();
      await untilStreamsOpened(4);
      expect(sleeps).toEqual([1_000, 1_000]);
      expect(breakageLogs('error')).toHaveLength(3);
    });

    describe('a connection that delivered nothing but stayed open', () => {
      const FIVE_MINUTES_MS = 5 * 60 * 1_000;

      beforeEach(() => {
        // Only Date: promises, setImmediate and vi.waitFor keep running for real.
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-30T00:00:00Z'));
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it('for 5 minutes counts as fruitful: no wait and an error log', async () => {
        const sleeps: number[] = [];
        await startAndDrain(
          createVaultInstructionWatcher({ sleep: recordingSleep(sleeps) }),
        );
        streams[0].dropCursor();
        await untilStreamsOpened(2);

        vi.setSystemTime(Date.now() + FIVE_MINUTES_MS);
        streams[1].dropCursor();
        await untilStreamsOpened(3);

        expect(sleeps).toEqual([1_000]);
        expect(breakageLogs('error')).toHaveLength(2);
        expect(breakageLogs('debug')).toHaveLength(0);
      });

      it('for clearly less than 5 minutes still counts as fruitless', async () => {
        const sleeps: number[] = [];
        await startAndDrain(
          createVaultInstructionWatcher({ sleep: recordingSleep(sleeps) }),
        );
        streams[0].dropCursor();
        await untilStreamsOpened(2);

        // A margin: vi.waitFor moves the faked clock on by its polling interval.
        vi.setSystemTime(Date.now() + FIVE_MINUTES_MS - 1_000);
        streams[1].dropCursor();
        await untilStreamsOpened(3);

        expect(sleeps).toEqual([1_000, 2_000]);
        expect(breakageLogs('error')).toHaveLength(1);
        expect(breakageLogs('debug')).toHaveLength(1);
      });
    });

    it('starts counting again after stop() and start()', async () => {
      const sleeps: number[] = [];
      const watcher = createVaultInstructionWatcher({
        sleep: recordingSleep(sleeps),
      });
      await startAndDrain(watcher);
      streams[0].dropCursor();
      await untilStreamsOpened(2);
      await watcher.stop();

      await startAndDrain(watcher);
      streams[2].dropCursor();
      await untilStreamsOpened(4);

      expect(sleeps).toEqual([1_000, 1_000]);
    });

    it('stop() during the wait before reconnecting resolves and opens no stream', async () => {
      const waiting = gate();
      const watcher = createVaultInstructionWatcher({
        sleep: (_ms, signal) => {
          waiting.open();
          return untilAborted(signal).then(() => undefined);
        },
      });
      await startAndDrain(watcher);
      streams[0].dropCursor();
      await waiting.opened;

      await watcher.stop();
      await settle();

      expect(streams).toHaveLength(1);
      expect(mocks.getSingleton).toHaveBeenCalledTimes(1);
    });
  });

  describe('the saved resume token', () => {
    it('is discarded when the stream opened from it broke before delivering anything', async () => {
      mocks.savedToken = { _data: 'unusable' };
      const startAtOperationTime = { t: 2, i: 1 };
      mocks.currentOperationTime.mockResolvedValue(startAtOperationTime);
      await startAndDrain(createVaultInstructionWatcher({ sleep: noSleep }));

      streams[0].rejectResumeToken(new Error('unusable resume token'));
      await untilStreamsOpened(2);

      expect(mocks.watchInserts.mock.calls).toEqual([
        [{ resumeToken: { _data: 'unusable' } }],
        [{ startAtOperationTime }],
      ]);
      expect(mocks.savedToken).toBeNull();
    });

    it('is kept when the stream opened from it had delivered an instruction', async () => {
      mocks.savedToken = { _data: 'saved' };
      await startAndDrain(createVaultInstructionWatcher({ sleep: noSleep }));
      const delivered = { _data: 'delivered' };
      deliver('delivered', delivered);
      await vi.waitFor(() => expect(mocks.savedToken).toBe(delivered));

      streams[0].dropCursor();
      await untilStreamsOpened(2);

      expect(mocks.watchInserts.mock.calls[1]).toEqual([
        { resumeToken: delivered },
      ]);
    });
  });

  describe('during startup', () => {
    it('reconnects after the startup drain when the stream breaks during it', async () => {
      const drainMayFinish = gate();
      mocks.pendingIds = ['pending'];
      processWith(async () => {
        await drainMayFinish.opened;
        return 'processed';
      });
      const starting = createVaultInstructionWatcher({
        sleep: noSleep,
      }).start();
      await vi.waitFor(() => expect(processedIds()).toEqual(['pending']));

      streams[0].emit('error', new Error('stream failed'));
      await settle();
      expect(streams).toHaveLength(1);

      drainMayFinish.open();
      await starting;
      await untilStreamsOpened(2);
      expect(streams).toHaveLength(2);
    });

    it('reconnects and drains again when processing the startup drain fails unexpectedly, then keeps processing', async () => {
      mocks.pendingIds = ['pending'];
      mocks.processInstruction.mockRejectedValueOnce(new Error('bug'));
      const watcher = createVaultInstructionWatcher({ sleep: noSleep });

      await watcher.start();
      await untilStreamsOpened(2);
      await vi.waitFor(() =>
        expect(processedIds()).toEqual(['pending', 'pending']),
      );
      mocks.pendingIds = [];
      await deliverAndProcess('after-reconnecting');

      expect(streams[0].closed).toBe(true);
      expect(errorLogs(BREAKAGE_MESSAGES)).toEqual([
        [
          expect.objectContaining({
            changeStreamError: expect.stringContaining('bug'),
          }),
          expect.any(String),
        ],
      ]);
      await watcher.stop();
    });

    it('rejects start() and does not reconnect when the stream breaks and then the startup drain fails', async () => {
      mocks.readPending.mockImplementation(() => {
        stream.emit('error', new Error('stream failed'));
        return Promise.reject(new Error('database unavailable'));
      });
      const watcher = createVaultInstructionWatcher({ sleep: noSleep });

      await expect(watcher.start()).rejects.toMatchObject({
        message: 'database unavailable',
      });
      await settle();

      expect(streams).toHaveLength(1);
      expect(streams[0].closed).toBe(true);
      await expect(watcher.stop()).resolves.toBeUndefined();
    });
  });
});
