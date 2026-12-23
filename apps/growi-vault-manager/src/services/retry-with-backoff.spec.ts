import { describe, expect, it, vi } from 'vitest';

import { retryWithBackoff } from './retry-with-backoff.js';

const recordingSleep = () => {
  const delays: number[] = [];
  const sleep = (ms: number): Promise<void> => {
    delays.push(ms);
    return Promise.resolve();
  };
  return { delays, sleep };
};

describe('retryWithBackoff', () => {
  it('returns the value and attempt count when the first attempt succeeds', async () => {
    const { delays, sleep } = recordingSleep();

    const result = await retryWithBackoff(() => Promise.resolve('ok'), {
      schedule: { delaysMs: [10, 20], repeatLast: false },
      signal: new AbortController().signal,
      sleep,
    });

    expect(result).toEqual({ status: 'succeeded', value: 'ok', attempts: 1 });
    expect(delays).toEqual([]);
  });

  it('waits following the schedule in order and succeeds on a later attempt', async () => {
    const { delays, sleep } = recordingSleep();

    const result = await retryWithBackoff(
      (attempt) => {
        if (attempt < 3) return Promise.reject(new Error(`fail ${attempt}`));
        return Promise.resolve(`done at ${attempt}`);
      },
      {
        schedule: { delaysMs: [10, 20, 40], repeatLast: false },
        signal: new AbortController().signal,
        sleep,
      },
    );

    expect(result).toEqual({
      status: 'succeeded',
      value: 'done at 3',
      attempts: 3,
    });
    expect(delays).toEqual([10, 20]);
  });

  it('passes a 1-based attempt number to step', async () => {
    const { sleep } = recordingSleep();
    const seen: number[] = [];

    await retryWithBackoff(
      (attempt) => {
        seen.push(attempt);
        return attempt < 3 ? Promise.reject(new Error('x')) : Promise.resolve();
      },
      {
        schedule: { delaysMs: [1, 1], repeatLast: false },
        signal: new AbortController().signal,
        sleep,
      },
    );

    expect(seen).toEqual([1, 2, 3]);
  });

  it('returns exhausted with the last error after delaysMs.length + 1 attempts', async () => {
    const { delays, sleep } = recordingSleep();

    const result = await retryWithBackoff(
      (attempt) => {
        return Promise.reject(new Error(`fail ${attempt}`));
      },
      {
        schedule: { delaysMs: [1, 2, 4], repeatLast: false },
        signal: new AbortController().signal,
        sleep,
      },
    );

    expect(result.status).toBe('exhausted');
    if (result.status !== 'exhausted') return;
    expect(result.attempts).toBe(4);
    expect(result.lastError).toEqual(new Error('fail 4'));
    expect(delays).toEqual([1, 2, 4]);
  });

  it('keeps retrying with the last delay when repeatLast is true', async () => {
    const { delays, sleep } = recordingSleep();

    const result = await retryWithBackoff(
      (attempt) => {
        return attempt < 6
          ? Promise.reject(new Error('x'))
          : Promise.resolve(attempt);
      },
      {
        schedule: { delaysMs: [1, 2], repeatLast: true },
        signal: new AbortController().signal,
        sleep,
      },
    );

    expect(result).toEqual({ status: 'succeeded', value: 6, attempts: 6 });
    expect(delays).toEqual([1, 2, 2, 2, 2]);
  });

  it('never returns exhausted when repeatLast is true; stops only on abort', async () => {
    const controller = new AbortController();
    let sleeps = 0;
    const sleep = (): Promise<void> => {
      sleeps += 1;
      if (sleeps === 10) controller.abort();
      return Promise.resolve();
    };

    const result = await retryWithBackoff(
      () => Promise.reject(new Error('x')),
      {
        schedule: { delaysMs: [5], repeatLast: true },
        signal: controller.signal,
        sleep,
      },
    );

    expect(result).toEqual({ status: 'aborted', attempts: 10 });
  });

  it('returns aborted without calling step when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const step = vi.fn(() => Promise.resolve('never'));

    const result = await retryWithBackoff(step, {
      schedule: { delaysMs: [1], repeatLast: false },
      signal: controller.signal,
    });

    expect(result).toEqual({ status: 'aborted', attempts: 0 });
    expect(step).not.toHaveBeenCalled();
  });

  it('returns aborted when the signal aborts while waiting, and does not call step again', async () => {
    const controller = new AbortController();
    const step = vi.fn(() => Promise.reject(new Error('x')));
    const sleep = (): Promise<void> => {
      controller.abort();
      return Promise.resolve();
    };

    const result = await retryWithBackoff(step, {
      schedule: { delaysMs: [1000, 1000], repeatLast: false },
      signal: controller.signal,
      sleep,
    });

    expect(result).toEqual({ status: 'aborted', attempts: 1 });
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('lets a running step finish: a success while aborting is still succeeded', async () => {
    const controller = new AbortController();

    const result = await retryWithBackoff(
      () => {
        controller.abort();
        return Promise.resolve('value');
      },
      {
        schedule: { delaysMs: [1], repeatLast: false },
        signal: controller.signal,
      },
    );

    expect(result).toEqual({
      status: 'succeeded',
      value: 'value',
      attempts: 1,
    });
  });

  it('returns aborted without waiting when a failed step settles after abort', async () => {
    const controller = new AbortController();
    const { delays, sleep } = recordingSleep();

    const result = await retryWithBackoff(
      () => {
        controller.abort();
        return Promise.reject(new Error('x'));
      },
      {
        schedule: { delaysMs: [1, 1], repeatLast: false },
        signal: controller.signal,
        sleep,
      },
    );

    expect(result).toEqual({ status: 'aborted', attempts: 1 });
    expect(delays).toEqual([]);
  });

  it('turns a synchronously throwing step into a result instead of throwing', async () => {
    const { sleep } = recordingSleep();
    const boom = new Error('sync');

    const result = await retryWithBackoff(
      () => {
        throw boom;
      },
      {
        schedule: { delaysMs: [], repeatLast: false },
        signal: new AbortController().signal,
        sleep,
      },
    );

    expect(result).toEqual({
      status: 'exhausted',
      attempts: 1,
      lastError: boom,
    });
  });

  it('tells onFailure about every failed attempt', async () => {
    const { sleep } = recordingSleep();
    const failures: { attempt: number; error: unknown }[] = [];

    await retryWithBackoff(
      (attempt) => {
        return attempt < 3
          ? Promise.reject(new Error(`fail ${attempt}`))
          : Promise.resolve();
      },
      {
        schedule: { delaysMs: [1, 1, 1], repeatLast: false },
        signal: new AbortController().signal,
        onFailure: (failure) => failures.push(failure),
        sleep,
      },
    );

    expect(failures).toEqual([
      { attempt: 1, error: new Error('fail 1') },
      { attempt: 2, error: new Error('fail 2') },
    ]);
  });

  describe('default sleep', () => {
    it('waits for the requested delay before retrying', async () => {
      vi.useFakeTimers();
      try {
        let attempts = 0;
        const promise = retryWithBackoff(
          () => {
            attempts += 1;
            return attempts < 2
              ? Promise.reject(new Error('x'))
              : Promise.resolve('ok');
          },
          {
            schedule: { delaysMs: [1000], repeatLast: false },
            signal: new AbortController().signal,
          },
        );

        await vi.advanceTimersByTimeAsync(999);
        expect(attempts).toBe(1);

        await vi.advanceTimersByTimeAsync(1);
        await expect(promise).resolves.toEqual({
          status: 'succeeded',
          value: 'ok',
          attempts: 2,
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('resolves early with aborted when the signal aborts during the wait', async () => {
      vi.useFakeTimers();
      try {
        const controller = new AbortController();
        const step = vi.fn(() => Promise.reject(new Error('x')));
        const promise = retryWithBackoff(step, {
          schedule: { delaysMs: [60_000], repeatLast: false },
          signal: controller.signal,
        });

        await vi.advanceTimersByTimeAsync(1000);
        controller.abort();

        await expect(promise).resolves.toEqual({
          status: 'aborted',
          attempts: 1,
        });
        expect(step).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
