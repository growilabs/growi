import type {
  BackfillNotIndexedCounts,
  BacklinksBackfillState,
} from '../../interfaces/page-link-backfill';
import {
  type BackfillAdminView,
  type BackfillControls,
  type SkippedRunControl,
  toBackfillAdminView,
} from './backfill-admin-view';

const stateOf = (
  overrides: Partial<BacklinksBackfillState> = {},
): BacklinksBackfillState => ({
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
  notIncludedCount: null,
  notIndexed: null,
  ...overrides,
});

const PARTIAL = {
  coverage: 'partial',
  coveredSince: '2026-03-01T12:00:00.000Z',
} as const;
const RETRY_AT = '2026-03-02T12:00:00.000Z';

const START_ONLY: BackfillControls = {
  stop: false,
  resume: false,
  start: 'enabled',
};
const NONE: BackfillControls = { stop: false, resume: false, start: 'none' };

// design.md, "Admin settings (what the admin sees)": one state at a time, read from the job
// document, each with its own controls.
describe('toBackfillAdminView', () => {
  it.each<
    [
      string,
      BacklinksBackfillState,
      BackfillAdminView['kind'],
      BackfillControls,
    ]
  >([
    ['coverage none, idle', stateOf(), 'notStarted', START_ONLY],
    [
      'requested',
      stateOf({ status: 'requested' }),
      'running',
      { stop: true, resume: false, start: 'disabled' },
    ],
    [
      'running',
      stateOf({ status: 'running', runTotal: 100, processed: 10 }),
      'running',
      { stop: true, resume: false, start: 'disabled' },
    ],
    [
      'running with a stop requested',
      stateOf({ status: 'running', stopRequested: true }),
      'stopping',
      NONE,
    ],
    [
      'failed with a retry due',
      stateOf({ status: 'failed', retryAt: RETRY_AT, failedAttempts: 1 }),
      'failedRetryDue',
      { stop: true, resume: true, start: 'disabled' },
    ],
    [
      'failed with no retry due',
      stateOf({ status: 'failed', failedAttempts: 4 }),
      'failed',
      { stop: false, resume: true, start: 'enabled' },
    ],
    // A run that fails while a Stop is pending keeps the flag; it is not "stopping".
    [
      'failed while a stop was pending',
      stateOf({ status: 'failed', stopRequested: true }),
      'failed',
      { stop: false, resume: true, start: 'enabled' },
    ],
    [
      'stopped',
      stateOf({ status: 'stopped', runTotal: 100, processed: 40 }),
      'stopped',
      { stop: false, resume: true, start: 'enabled' },
    ],
    ['coverage partial, idle', stateOf({ ...PARTIAL }), 'partial', START_ONLY],
    [
      'coverage partial after a complete run',
      stateOf({ ...PARTIAL, status: 'complete' }),
      'partial',
      START_ONLY,
    ],
    [
      'coverage all',
      stateOf({ status: 'complete', coverage: 'all' }),
      'all',
      NONE,
    ],
    [
      'coverage none after a run that covered nothing new',
      stateOf({ status: 'complete' }),
      'notStarted',
      START_ONLY,
    ],
  ])('shows %s', (_label, state, kind, controls) => {
    const view = toBackfillAdminView(state);

    expect(view.kind).toBe(kind);
    expect(view.controls).toEqual(controls);
  });
});

const notIndexed = (
  count: number,
  overCapCount = 0,
): BackfillNotIndexedCounts => ({ count, overCapCount });

const REST_STATES: ReadonlyArray<[string, Partial<BacklinksBackfillState>]> = [
  ['not started', {}],
  ['failed with no retry due', { status: 'failed', failedAttempts: 4 }],
  ['stopped', { status: 'stopped', runTotal: 100, processed: 40 }],
  ['partial', { ...PARTIAL }],
  ['all', { status: 'complete', coverage: 'all' }],
];

const ACTIVE_STATES: ReadonlyArray<[string, Partial<BacklinksBackfillState>]> =
  [
    ['requested', { status: 'requested' }],
    ['running', { status: 'running', runTotal: 100 }],
    ['stopping', { status: 'running', runTotal: 100, stopRequested: true }],
    [
      'failed with a retry due',
      { status: 'failed', retryAt: RETRY_AT, failedAttempts: 1 },
    ],
  ];

// design.md, "Admin settings (what the admin sees)", the rows on recorded skipped pages.
describe('toBackfillAdminView skipped pages', () => {
  // Clearing is a new run, so it would discard the position Resume continues from.
  it.each<[string, SkippedRunControl['kind']]>([
    ['not started', 'clear'],
    ['partial', 'clear'],
    ['all', 'clear'],
    ['stopped', 'none'],
    ['failed with no retry due', 'none'],
  ])('with every recorded entry done, %s: offers %s', (label, kind) => {
    const overrides = new Map(REST_STATES).get(label);
    const view = toBackfillAdminView(
      stateOf({ ...overrides, notIndexed: notIndexed(0) }),
    );

    expect(view.skippedRun).toEqual({ kind });
    expect(view.notIndexedPages).toBeNull();
  });

  describe.each(REST_STATES)('at rest: %s', (_label, overrides) => {
    it('offers the run without the opt-in for entries not done and none over the cap', () => {
      const view = toBackfillAdminView(
        stateOf({ ...overrides, notIndexed: notIndexed(3) }),
      );

      expect(view.skippedRun).toEqual({
        kind: 'start',
        offersIgnoreSizeCap: false,
      });
      expect(view.notIndexedPages).toBe(3);
    });

    it('offers the opt-in while an over_cap entry is not done', () => {
      const view = toBackfillAdminView(
        stateOf({ ...overrides, notIndexed: notIndexed(3, 2) }),
      );

      expect(view.skippedRun).toEqual({
        kind: 'start',
        offersIgnoreSizeCap: true,
      });
    });

    it('offers nothing when no entry is recorded', () => {
      const view = toBackfillAdminView(
        stateOf({ ...overrides, notIndexed: null }),
      );

      expect(view.skippedRun).toEqual({ kind: 'none' });
      expect(view.notIndexedPages).toBeNull();
    });
  });

  describe.each(ACTIVE_STATES)('while active: %s', (_label, overrides) => {
    it('offers no run over skipped pages, and still reports the count', () => {
      const view = toBackfillAdminView(
        stateOf({ ...overrides, notIndexed: notIndexed(3, 1) }),
      );

      expect(view.skippedRun).toEqual({ kind: 'none' });
      expect(view.notIndexedPages).toBe(3);
    });
  });

  it('tells coverage all with entries not done from coverage all without', () => {
    const all = { status: 'complete', coverage: 'all' } as const;

    expect(
      toBackfillAdminView(stateOf({ ...all, notIndexed: notIndexed(2) })),
    ).toMatchObject({ kind: 'allButSkipped', controls: NONE });
    expect(
      toBackfillAdminView(stateOf({ ...all, notIndexed: notIndexed(0) })).kind,
    ).toBe('all');
    expect(toBackfillAdminView(stateOf(all)).kind).toBe('all');
  });

  // The server refuses a date scope at coverage all, and 4.8 offers only the run over skipped pages.
  it.each([
    ['requested', { status: 'requested' }],
    ['running', { status: 'running', runTotal: 5 }],
    ['stopping', { status: 'running', runTotal: 5, stopRequested: true }],
    ['stopped', { status: 'stopped', runTotal: 5 }],
    ['failed', { status: 'failed', failedAttempts: 4 }],
    [
      'failed with a retry due',
      { status: 'failed', retryAt: RETRY_AT, failedAttempts: 1 },
    ],
  ] satisfies Array<
    [string, Partial<BacklinksBackfillState>]
  >)('offers no date scope for a run %s at coverage all, and keeps Stop and Resume as the state says', (_label, overrides) => {
    const atAll = toBackfillAdminView(
      stateOf({ ...overrides, coverage: 'all', notIndexed: notIndexed(2) }),
    );
    const elsewhere = toBackfillAdminView(
      stateOf({ ...overrides, ...PARTIAL }),
    );

    expect(atAll.controls.start).toBe('none');
    expect(atAll.controls.stop).toBe(elsewhere.controls.stop);
    expect(atAll.controls.resume).toBe(elsewhere.controls.resume);
  });
});

describe('toBackfillAdminView showsProgress', () => {
  it.each<[string, BacklinksBackfillState, boolean]>([
    ['a request not yet claimed', stateOf({ status: 'requested' }), false],
    [
      'a running run',
      stateOf({ status: 'running', runTotal: 100, processed: 10 }),
      true,
    ],
    [
      'a run stopping',
      stateOf({ status: 'running', runTotal: 100, stopRequested: true }),
      true,
    ],
    [
      'a stopped run',
      stateOf({ status: 'stopped', runTotal: 100, processed: 40 }),
      false,
    ],
    [
      'a failed run',
      stateOf({ status: 'failed', runTotal: 100, retryAt: RETRY_AT }),
      false,
    ],
    [
      'a completed run with partial coverage',
      stateOf({ ...PARTIAL, status: 'complete', runTotal: 150 }),
      true,
    ],
    [
      'a completed run that covered every page',
      stateOf({ status: 'complete', coverage: 'all', runTotal: 150 }),
      true,
    ],
    [
      'an empty run that left the coverage at none',
      stateOf({ status: 'complete', runTotal: 0 }),
      false,
    ],
    ['coverage partial, idle', stateOf({ ...PARTIAL }), false],
    [
      'a completed run over skipped pages that left the coverage at none',
      stateOf({ status: 'complete', runTotal: 5, processed: 5 }),
      false,
    ],
    [
      'a completed run over skipped pages at coverage all',
      stateOf({ status: 'complete', coverage: 'all', runTotal: 5 }),
      true,
    ],
    [
      'a completed run over no page at coverage partial',
      stateOf({ ...PARTIAL, status: 'complete', runTotal: 0 }),
      false,
    ],
    [
      'a completed run over no page at coverage all',
      stateOf({ status: 'complete', coverage: 'all', runTotal: 0 }),
      false,
    ],
  ])('for %s: %s', (_label, state, showsProgress) => {
    expect(toBackfillAdminView(state).showsProgress).toBe(showsProgress);
  });
});
