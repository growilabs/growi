import {
  type BackfillNotIndexedCounts,
  BacklinksBackfillJobStatus,
  type BacklinksBackfillProgressData,
  type BacklinksBackfillState,
} from '../../interfaces/page-link-backfill';

// The pages a run skipped were recorded as not indexed, so at least that many are.
const notIndexedAfterRun = (
  current: BackfillNotIndexedCounts | null,
  skippedPages: number,
): BackfillNotIndexedCounts | null =>
  skippedPages === 0
    ? current
    : {
        count: Math.max(current?.count ?? 0, skippedPages),
        overCapCount: current?.overCapCount ?? 0,
      };

/**
 * The cached job state after a progress event. The event has no page counts, so a completed run
 * keeps only what still holds of the cached ones until the next GET.
 */
export const foldBackfillProgress = (
  state: BacklinksBackfillState,
  data: BacklinksBackfillProgressData,
): BacklinksBackfillState => {
  if (data.status !== BacklinksBackfillJobStatus.COMPLETE) {
    return { ...state, ...data };
  }
  return {
    ...state,
    ...data,
    notIncludedCount:
      data.coveredSince === state.coveredSince ? state.notIncludedCount : null,
    notIndexed: notIndexedAfterRun(state.notIndexed, data.skippedPages),
  };
};
