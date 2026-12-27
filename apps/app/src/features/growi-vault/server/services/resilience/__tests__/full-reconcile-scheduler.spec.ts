import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  computeNextDueAt,
  createFullReconcileScheduler,
  type FullReconcileSchedulerDeps,
} from '../full-reconcile-scheduler';

const HOUR_MS = 3_600_000;
const INTERVAL_MS = 86_400_000;
const NOW = new Date('2026-12-10T00:00:00Z');

type LatestRun = Awaited<
  ReturnType<FullReconcileSchedulerDeps['findLatestFullRun']>
>;

const runStartedAgo = (
  ms: number,
  status: 'running' | 'done' = 'done',
): LatestRun => ({ status, startedAt: new Date(NOW.getTime() - ms) });

const setup = (
  overrides: Partial<{
    intervalMs: number;
    latestRun: LatestRun;
    isBootstrapDone: () => Promise<boolean>;
    isFullReconcilePending: () => Promise<boolean>;
    writeInstruction: FullReconcileSchedulerDeps['writeInstruction'];
  }> = {},
) => {
  const writeInstruction = vi.fn(
    overrides.writeInstruction ?? (async () => true),
  );
  const scheduler = createFullReconcileScheduler({
    isBootstrapDone: vi.fn(overrides.isBootstrapDone ?? (async () => true)),
    isFullReconcilePending: vi.fn(
      overrides.isFullReconcilePending ?? (async () => false),
    ),
    findLatestFullRun: vi.fn(async () => overrides.latestRun ?? null),
    writeInstruction,
    intervalMs: overrides.intervalMs ?? INTERVAL_MS,
  });
  return { scheduler, writeInstruction };
};

describe('FullReconcileScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes an all-scope reconcile with a fresh runId and no page limit when no full run exists', async () => {
    const { scheduler, writeInstruction } = setup();
    scheduler.start();

    await vi.advanceTimersByTimeAsync(0);

    expect(writeInstruction).toHaveBeenCalledTimes(1);
    expect(writeInstruction).toHaveBeenCalledWith({
      op: 'reconcile',
      payload: {
        runId: expect.any(String),
        scope: { kind: 'all' },
        maxPages: null,
      },
    });
    await scheduler.stop();
  });

  it('does not write while the latest full run started less than an interval ago', async () => {
    const { scheduler, writeInstruction } = setup({
      latestRun: runStartedAgo(INTERVAL_MS - 1),
    });
    scheduler.start();

    await vi.advanceTimersByTimeAsync(0);

    expect(writeInstruction).not.toHaveBeenCalled();
    await scheduler.stop();
  });

  it('writes on the first check after a restart when the latest full run is older than an interval', async () => {
    const { scheduler, writeInstruction } = setup({
      latestRun: runStartedAgo(INTERVAL_MS),
    });
    scheduler.start();

    await vi.advanceTimersByTimeAsync(0);

    expect(writeInstruction).toHaveBeenCalledTimes(1);
    await scheduler.stop();
  });

  it('becomes due while running, checking at least hourly', async () => {
    const { scheduler, writeInstruction } = setup({
      latestRun: runStartedAgo(INTERVAL_MS - HOUR_MS / 2),
    });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeInstruction).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(HOUR_MS);

    expect(writeInstruction).toHaveBeenCalledTimes(1);
    await scheduler.stop();
  });

  it('does not write while a full run is running, however old it is', async () => {
    const { scheduler, writeInstruction } = setup({
      latestRun: runStartedAgo(INTERVAL_MS * 3, 'running'),
    });
    scheduler.start();

    await vi.advanceTimersByTimeAsync(HOUR_MS * 2);

    expect(writeInstruction).not.toHaveBeenCalled();
    await scheduler.stop();
  });

  it('does not write while a full reconcile instruction still waits', async () => {
    const { scheduler, writeInstruction } = setup({
      isFullReconcilePending: async () => true,
    });
    scheduler.start();

    await vi.advanceTimersByTimeAsync(HOUR_MS * 2);

    expect(writeInstruction).not.toHaveBeenCalled();
    await scheduler.stop();
  });

  it('does not write before the bootstrap is done', async () => {
    const { scheduler, writeInstruction } = setup({
      isBootstrapDone: async () => false,
    });
    scheduler.start();

    await vi.advanceTimersByTimeAsync(HOUR_MS * 2);

    expect(writeInstruction).not.toHaveBeenCalled();
    await scheduler.stop();
  });

  it('retries on the next check after a failed write', async () => {
    const { scheduler, writeInstruction } = setup({
      writeInstruction: vi
        .fn<FullReconcileSchedulerDeps['writeInstruction']>()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true),
    });
    scheduler.start();

    await vi.advanceTimersByTimeAsync(0);
    expect(writeInstruction).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(HOUR_MS);
    expect(writeInstruction).toHaveBeenCalledTimes(2);
    await scheduler.stop();
  });

  it('survives a rejecting dependency and keeps checking', async () => {
    const { scheduler, writeInstruction } = setup({
      isBootstrapDone: vi
        .fn<() => Promise<boolean>>()
        .mockRejectedValueOnce(new Error('db down'))
        .mockResolvedValue(true),
    });
    scheduler.start();

    await vi.advanceTimersByTimeAsync(0);
    expect(writeInstruction).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(HOUR_MS);
    expect(writeInstruction).toHaveBeenCalledTimes(1);
    await scheduler.stop();
  });

  it('stop() clears the timer', async () => {
    const { scheduler, writeInstruction } = setup({
      isBootstrapDone: async () => false,
    });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    await scheduler.stop();

    const checks = vi.getTimerCount();

    expect(checks).toBe(0);
    expect(writeInstruction).not.toHaveBeenCalled();
  });

  it('start() twice keeps a single timer', async () => {
    const { scheduler } = setup();
    scheduler.start();
    scheduler.start();

    expect(vi.getTimerCount()).toBe(1);
    await scheduler.stop();
  });

  describe('a misconfigured interval', () => {
    it.each([
      0,
      -5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ])('does not make the timer fire in a tight loop (%s)', async (intervalMs) => {
      const { scheduler, writeInstruction } = setup({
        intervalMs,
        latestRun: runStartedAgo(1),
      });
      scheduler.start();

      await vi.advanceTimersByTimeAsync(HOUR_MS - 1);

      expect(writeInstruction).not.toHaveBeenCalled();
      await scheduler.stop();
    });

    it('keeps the timer delay within the range setInterval accepts', async () => {
      const spy = vi.spyOn(globalThis, 'setInterval');
      const { scheduler } = setup({ intervalMs: 2 ** 40 });
      scheduler.start();

      const delay = spy.mock.calls[0]?.[1];
      expect(delay).toBe(HOUR_MS);
      await scheduler.stop();
      spy.mockRestore();
    });
  });
});

describe('computeNextDueAt', () => {
  it('is one interval after the latest full run started', () => {
    const startedAt = new Date('2026-12-09T00:00:00Z');

    expect(computeNextDueAt(startedAt, INTERVAL_MS)).toEqual(
      new Date('2026-12-10T00:00:00Z'),
    );
  });

  it('is null when no full run exists yet', () => {
    expect(computeNextDueAt(null, INTERVAL_MS)).toBeNull();
  });
});
