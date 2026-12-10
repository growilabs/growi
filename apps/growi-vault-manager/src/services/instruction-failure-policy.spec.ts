import { describe, expect, it } from 'vitest';

import {
  BOUNDED_RETRY_SCHEDULE,
  FAILURE_POLICY_BY_OP,
  failurePolicyFor,
  requeueDelayMs,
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
    'place-pages',
    'reconcile',
    'rebuild',
  ])('requeues until success for %s', (op) => {
    expect(failurePolicyFor(op)).toEqual({
      op,
      policy: { kind: 'requeue-until-success' },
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

  it('covers exactly the five legacy ops and the three placement ops', () => {
    expect(Object.keys(FAILURE_POLICY_BY_OP).sort()).toEqual([
      'bulk-upsert',
      'place-pages',
      'rebuild',
      'reconcile',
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
    expect(scheduleFor({ kind: 'requeue-until-success' })).toBe(
      UNBOUNDED_RETRY_SCHEDULE,
    );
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
