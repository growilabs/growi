import type {
  BackfillNotIndexedCounts,
  BacklinksBackfillState,
} from '../../interfaces/page-link-backfill';

export type BackfillAdminViewKind =
  | 'notStarted'
  | 'running'
  | 'stopping'
  | 'failedRetryDue'
  | 'failed'
  | 'stopped'
  | 'partial'
  /** Coverage `all` with recorded skipped pages not indexed yet, so it cannot claim every page. */
  | 'allButSkipped'
  | 'all';

export interface BackfillControls {
  readonly stop: boolean;
  readonly resume: boolean;
  /** The scope picker and Start; `disabled` keeps them visible while a run is active. */
  readonly start: 'enabled' | 'disabled' | 'none';
}

/** The run over the recorded skipped pages; `clear` only removes the entries already done. */
export type SkippedRunControl =
  | { readonly kind: 'none' }
  | { readonly kind: 'clear' }
  | { readonly kind: 'start'; readonly offersIgnoreSizeCap: boolean };

export interface BackfillAdminView {
  readonly kind: BackfillAdminViewKind;
  readonly controls: BackfillControls;
  readonly skippedRun: SkippedRunControl;
  /** Skipped pages not indexed yet, in every state; null when there is none. */
  readonly notIndexedPages: number | null;
  /** Processed of `runTotal`, with the percent and the skipped pages. */
  readonly showsProgress: boolean;
}

interface ControlsRow extends BackfillControls {
  readonly offersSkippedRun: boolean;
}

// design.md, "Admin settings (what the admin sees)".
const CONTROLS: Readonly<Record<BackfillAdminViewKind, ControlsRow>> = {
  notStarted: {
    stop: false,
    resume: false,
    start: 'enabled',
    offersSkippedRun: true,
  },
  running: {
    stop: true,
    resume: false,
    start: 'disabled',
    offersSkippedRun: false,
  },
  stopping: {
    stop: false,
    resume: false,
    start: 'none',
    offersSkippedRun: false,
  },
  // The server counts a due retry as an active run and refuses a start over it.
  failedRetryDue: {
    stop: true,
    resume: true,
    start: 'disabled',
    offersSkippedRun: false,
  },
  failed: {
    stop: false,
    resume: true,
    start: 'enabled',
    offersSkippedRun: true,
  },
  stopped: {
    stop: false,
    resume: true,
    start: 'enabled',
    offersSkippedRun: true,
  },
  partial: {
    stop: false,
    resume: false,
    start: 'enabled',
    offersSkippedRun: true,
  },
  allButSkipped: {
    stop: false,
    resume: false,
    start: 'none',
    offersSkippedRun: true,
  },
  all: { stop: false, resume: false, start: 'none', offersSkippedRun: true },
};

const toKind = (
  state: BacklinksBackfillState,
  notIndexedCount: number,
): BackfillAdminViewKind => {
  switch (state.status) {
    case 'requested':
      return 'running';
    // Only a running run acts on the flag; a failed one keeps it without stopping anything.
    case 'running':
      return state.stopRequested ? 'stopping' : 'running';
    case 'failed':
      return state.retryAt != null ? 'failedRetryDue' : 'failed';
    case 'stopped':
      return 'stopped';
    case 'idle':
    case 'complete':
      switch (state.coverage) {
        case 'all':
          return notIndexedCount > 0 ? 'allButSkipped' : 'all';
        case 'partial':
          return 'partial';
        case 'none':
          return 'notStarted';
      }
  }
};

// A completed run keeps `status` and `runTotal` until the next Start, so its 100% bar stays
// under the coverage line until then. A run over skipped pages can complete at coverage `none`,
// where 100% would contradict "not started", and a run over no page has nothing to report.
const showsProgressOf = (
  state: BacklinksBackfillState,
  kind: BackfillAdminViewKind,
): boolean => {
  if (state.runTotal == null) return false;
  if (kind === 'running' || kind === 'stopping') return true;
  return (
    state.status === 'complete' && kind !== 'notStarted' && state.runTotal > 0
  );
};

const skippedRunOf = (
  notIndexed: BackfillNotIndexedCounts | null,
  offersResume: boolean,
): SkippedRunControl => {
  if (notIndexed == null) return { kind: 'none' };
  if (notIndexed.count > 0) {
    return { kind: 'start', offersIgnoreSizeCap: notIndexed.overCapCount > 0 };
  }
  // Clearing is a new run, so it would silently discard the position Resume continues from.
  return { kind: offersResume ? 'none' : 'clear' };
};

/** The one state the admin settings show for the job, with the controls it offers. */
export const toBackfillAdminView = (
  state: BacklinksBackfillState,
): BackfillAdminView => {
  const notIndexedCount = state.notIndexed?.count ?? 0;
  const kind = toKind(state, notIndexedCount);
  const { offersSkippedRun, ...controls } = CONTROLS[kind];
  return {
    kind,
    // Hidden, not just disabled: a run over skipped pages can be active, stopped or failed at
    // coverage `all`, where the server refuses a date scope even once the run is over.
    controls:
      state.coverage === 'all' ? { ...controls, start: 'none' } : controls,
    skippedRun: offersSkippedRun
      ? skippedRunOf(state.notIndexed, controls.resume)
      : { kind: 'none' },
    notIndexedPages: notIndexedCount > 0 ? notIndexedCount : null,
    showsProgress: showsProgressOf(state, kind),
  };
};
