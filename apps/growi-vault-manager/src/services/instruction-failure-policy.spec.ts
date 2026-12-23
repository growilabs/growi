import { describe, expect, it } from 'vitest';

import {
  BOUNDED_RETRY_SCHEDULE,
  FAILURE_POLICY_BY_OP,
  failurePolicyFor,
  scheduleFor,
  shouldReportRetry,
  UNBOUNDED_RETRY_SCHEDULE,
} from './instruction-failure-policy.js';

describe('failurePolicyFor', () => {
  it.each([
    'upsert',
    'bulk-upsert',
    'remove',
    'rename-prefix',
  ])('gives up after retries for %s', (op) => {
    expect(failurePolicyFor(op)).toEqual({
      op,
      policy: { kind: 'give-up-after-retries' },
    });
  });

  it('retries until success for reset-all', () => {
    expect(failurePolicyFor('reset-all')).toEqual({
      op: 'reset-all',
      policy: { kind: 'retry-until-success' },
    });
  });

  it.each([
    'grant-change-prefix',
    'some-unknown-op',
    '',
    'constructor',
    'toString',
    '__proto__',
    'hasOwnProperty',
  ])('returns undefined for %j', (op) => {
    expect(failurePolicyFor(op)).toBeUndefined();
  });

  it('covers exactly the five known ops', () => {
    expect(Object.keys(FAILURE_POLICY_BY_OP).sort()).toEqual([
      'bulk-upsert',
      'remove',
      'rename-prefix',
      'reset-all',
      'upsert',
    ]);
  });
});

describe('retry schedules', () => {
  it('bounded schedule waits 1, 2, 4, 8, 15, 30 seconds (60 in total) and does not repeat', () => {
    expect(BOUNDED_RETRY_SCHEDULE.delaysMs).toEqual([
      1_000, 2_000, 4_000, 8_000, 15_000, 30_000,
    ]);
    expect(BOUNDED_RETRY_SCHEDULE.repeatLast).toBe(false);
  });

  it('unbounded schedule starts with the same delays and repeats the last', () => {
    expect(UNBOUNDED_RETRY_SCHEDULE.delaysMs).toEqual(
      BOUNDED_RETRY_SCHEDULE.delaysMs,
    );
    expect(UNBOUNDED_RETRY_SCHEDULE.repeatLast).toBe(true);
  });

  it('maps each policy kind to its schedule', () => {
    expect(scheduleFor({ kind: 'give-up-after-retries' })).toBe(
      BOUNDED_RETRY_SCHEDULE,
    );
    expect(scheduleFor({ kind: 'retry-until-success' })).toBe(
      UNBOUNDED_RETRY_SCHEDULE,
    );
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
