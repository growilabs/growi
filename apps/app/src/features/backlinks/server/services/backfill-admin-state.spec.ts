import type { BackfillJobRow } from '../models/parse-backfill-job-row';
import {
  toBacklinksBackfillJobState,
  toBacklinksBackfillState,
} from './backfill-admin-state';

const COVERED_SINCE = new Date('2026-03-01T00:00:00.000Z');

const job = (overrides: Partial<BackfillJobRow> = {}): BackfillJobRow => ({
  status: 'idle',
  stopRequested: false,
  processed: 0,
  runTotal: null,
  skippedPages: 0,
  coverage: 'none',
  coveredSince: null,
  completedAt: null,
  lastError: null,
  failedAttempts: 0,
  retryAt: null,
  ...overrides,
});

describe('toBacklinksBackfillJobState', () => {
  it('reports the progress and coverage with dates as ISO strings, and no page counts', () => {
    const completedAt = new Date('2026-03-02T10:00:00.000Z');

    const state = toBacklinksBackfillJobState(
      job({
        status: 'stopped',
        processed: 40,
        runTotal: 100,
        skippedPages: 2,
        coverage: 'partial',
        coveredSince: COVERED_SINCE,
        completedAt,
        lastError: 'boom',
      }),
    );

    expect(state).toEqual({
      status: 'stopped',
      stopRequested: false,
      processed: 40,
      runTotal: 100,
      skippedPages: 2,
      coverage: 'partial',
      coveredSince: '2026-03-01T00:00:00.000Z',
      completedAt: '2026-03-02T10:00:00.000Z',
      lastError: 'boom',
      failedAttempts: 0,
      retryAt: null,
    });
  });

  it('reports a failed run waiting to retry with its count and retry time', () => {
    const state = toBacklinksBackfillJobState(
      job({
        status: 'failed',
        lastError: 'db down',
        failedAttempts: 2,
        retryAt: new Date('2026-03-02T10:15:00.000Z'),
      }),
    );

    expect(state).toMatchObject({
      status: 'failed',
      failedAttempts: 2,
      retryAt: '2026-03-02T10:15:00.000Z',
    });
  });

  it('never exposes the claim holder', () => {
    // The full stored row, as the route reads it.
    const row = {
      ...job({ status: 'running' }),
      claimedBy: 'host:123:uuid',
      leaseExpiresAt: new Date(),
    };

    const state = toBacklinksBackfillJobState(row);

    expect(state).not.toHaveProperty('claimedBy');
    expect(state).not.toHaveProperty('leaseExpiresAt');
  });

  it('reads a partial coverage without its boundary as none, as the run does', () => {
    const state = toBacklinksBackfillJobState(
      job({ coverage: 'partial', coveredSince: null }),
    );

    expect(state).toMatchObject({ coverage: 'none', coveredSince: null });
  });

  it('throws on a status the job never writes', () => {
    expect(() =>
      toBacklinksBackfillJobState(job({ status: 'paused' })),
    ).toThrow(/paused/);
  });
});

describe('toBacklinksBackfillState', () => {
  it('reports the job state together with the page counts', () => {
    const row = job({ status: 'stopped', processed: 40, runTotal: 100 });

    const state = toBacklinksBackfillState(row, {
      notIncludedCount: 7,
      totalPageCount: 10,
    });

    expect(state).toEqual({
      ...toBacklinksBackfillJobState(row),
      notIncludedCount: 7,
      totalPageCount: 10,
    });
  });
});
