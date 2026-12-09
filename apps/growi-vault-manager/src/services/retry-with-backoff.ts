export interface RetrySchedule {
  /** Wait after the n-th failure is delaysMs[n - 1] milliseconds. */
  readonly delaysMs: readonly number[];
  /** true: keep repeating the last delay once delaysMs is used up. false: return 'exhausted'. */
  readonly repeatLast: boolean;
}

export type RetryResult<T> =
  | {
      readonly status: 'succeeded';
      readonly value: T;
      readonly attempts: number;
    }
  | {
      readonly status: 'exhausted';
      readonly attempts: number;
      readonly lastError: unknown;
    }
  | { readonly status: 'aborted'; readonly attempts: number };

export interface RetryOptions {
  readonly schedule: RetrySchedule;
  readonly signal: AbortSignal;
  /** Called once per failed attempt. */
  readonly onFailure?: (failure: {
    readonly attempt: number;
    readonly error: unknown;
  }) => void;
  /** Injectable wait. Must resolve (not reject) when the signal aborts. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

// Resolves on abort instead of rejecting; the caller decides by checking signal.aborted.
export const sleepUnlessAborted = (
  ms: number,
  signal: AbortSignal,
): Promise<void> =>
  new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }

    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

export async function retryWithBackoff<T>(
  step: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<RetryResult<T>> {
  const { schedule, signal, onFailure } = options;
  const sleep = options.sleep ?? sleepUnlessAborted;
  const { delaysMs, repeatLast } = schedule;

  let attempts = 0;
  for (;;) {
    if (signal.aborted) {
      return { status: 'aborted', attempts };
    }

    attempts += 1;
    const attempt = attempts;

    let error: unknown;
    try {
      // biome-ignore lint/performance/noAwaitInLoops: attempts are sequential by design
      const value = await step(attempt);
      return { status: 'succeeded', value, attempts: attempt };
    } catch (e) {
      error = e;
    }

    try {
      onFailure?.({ attempt, error });
    } catch {
      // A failing observer must not change the retry outcome.
    }

    // A step that was running when the signal fired is not interrupted; it is checked here.
    if (signal.aborted) {
      return { status: 'aborted', attempts: attempt };
    }

    const delayIndex = repeatLast
      ? Math.min(attempt - 1, delaysMs.length - 1)
      : attempt - 1;
    if (delayIndex >= delaysMs.length || delayIndex < 0) {
      return { status: 'exhausted', attempts: attempt, lastError: error };
    }

    await sleep(delaysMs[delayIndex], signal);
  }
}
