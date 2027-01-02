import type { RetrySchedule } from './retry-with-backoff.js';

const RETRY_DELAYS_MS: readonly number[] = [
  1_000, 2_000, 4_000, 8_000, 15_000, 30_000,
];

/** Never exhausted: a failing instruction is retried until it succeeds (research.md P5). */
export const UNBOUNDED_RETRY_SCHEDULE: RetrySchedule = {
  delaysMs: RETRY_DELAYS_MS,
  repeatLast: true,
};

/** The wait before requeueing an instruction that has failed `failures` (>= 1) times in a row. */
export function requeueDelayMs(failures: number): number {
  const { delaysMs } = UNBOUNDED_RETRY_SCHEDULE;
  return delaysMs[Math.min(Math.max(failures, 1), delaysMs.length) - 1];
}

const REPORT_EVERY_N_ATTEMPTS = 20;

/** True for attempt 1 and every 20th attempt after it (21, 41, ...). */
export function shouldReportRetry(attempt: number): boolean {
  return attempt >= 1 && (attempt - 1) % REPORT_EVERY_N_ATTEMPTS === 0;
}
