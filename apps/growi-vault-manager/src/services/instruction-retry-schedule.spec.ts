import { describe, expect, it } from 'vitest';

import {
  requeueDelayMs,
  shouldReportRetry,
  UNBOUNDED_RETRY_SCHEDULE,
} from './instruction-retry-schedule.js';

describe('UNBOUNDED_RETRY_SCHEDULE', () => {
  it('waits 1, 2, 4, 8, 15, 30 seconds and then repeats the last', () => {
    expect(UNBOUNDED_RETRY_SCHEDULE.delaysMs).toEqual([
      1_000, 2_000, 4_000, 8_000, 15_000, 30_000,
    ]);
    expect(UNBOUNDED_RETRY_SCHEDULE.repeatLast).toBe(true);
  });
});

describe('requeueDelayMs', () => {
  it.each([
    [1, 1_000],
    [2, 2_000],
    [5, 15_000],
    [6, 30_000],
    [7, 30_000],
    [100, 30_000],
  ])('waits after failure %i for %i ms', (failures, expected) => {
    expect(requeueDelayMs(failures)).toBe(expected);
  });
});

describe('shouldReportRetry', () => {
  it.each([
    [1, true],
    [2, false],
    [20, false],
    [21, true],
    [22, false],
    [41, true],
  ])('attempt %i -> %s', (attempt, expected) => {
    expect(shouldReportRetry(attempt)).toBe(expected);
  });
});
