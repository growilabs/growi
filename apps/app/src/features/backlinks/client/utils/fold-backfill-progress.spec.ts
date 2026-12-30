import type { BacklinksBackfillState } from '../../interfaces/page-link-backfill';
import { foldBackfillProgress } from './fold-backfill-progress';

const STATE: BacklinksBackfillState = {
  status: 'running',
  stopRequested: false,
  processed: 1,
  runTotal: 5,
  skippedPages: 0,
  coverage: 'all',
  coveredSince: null,
  completedAt: '2026-03-03T12:00:00.000Z',
  lastError: null,
  failedAttempts: 0,
  retryAt: null,
  notIncludedCount: null,
  notIndexed: { count: 3, overCapCount: 1 },
};

const completeWith = (skippedPages: number) =>
  foldBackfillProgress(STATE, {
    status: 'complete',
    processed: 5,
    runTotal: 5,
    skippedPages,
    coverage: 'all',
    coveredSince: null,
    completedAt: STATE.completedAt,
  });

describe('foldBackfillProgress not-indexed counts at the end of a run', () => {
  it('keeps the counts last read when the run skipped nothing', () => {
    expect(completeWith(0).notIndexed).toEqual({ count: 3, overCapCount: 1 });
  });

  it('counts at least the pages the run skipped', () => {
    expect(completeWith(5).notIndexed).toEqual({ count: 5, overCapCount: 1 });
  });
});
