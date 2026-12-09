import {
  isSkippedEntryDone,
  NO_SKIPPED_PAGE_CHANGES,
  OVER_CAP_PAGES_PER_RUN,
  planSkippedRun,
  type SkippedPageEntry,
  skippedRunWorkSet,
  toSkippedEntriesMerge,
  withPageIndexed,
  withPageSkipped,
} from './skipped-pages';

const REV_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const REV_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute, 0, 0));

/** A page id whose hex order follows `n`. */
const pageId = (n: number) => n.toString(16).padStart(24, '0');

const entry = (
  n: number,
  reason: 'over_cap' | 'failed',
  skippedAt: Date,
  revisionId: string | null = REV_A,
): SkippedPageEntry => ({ pageId: pageId(n), revisionId, reason, skippedAt });

describe('isSkippedEntryDone', () => {
  it.each<[string, string | null, string | null | undefined, boolean]>([
    ['the page is gone or no longer walkable', REV_A, undefined, true],
    ['the body was saved since the skip', REV_A, REV_B, true],
    ['the page is unchanged', REV_A, REV_A, false],
    ['a page without a revision is unchanged', null, null, false],
    ['a page without a revision got one', null, REV_A, true],
  ])('%s', (_case, revisionId, walkableRevision, done) => {
    expect(isSkippedEntryDone({ revisionId }, walkableRevision)).toBe(done);
  });
});

describe('planSkippedRun', () => {
  const walkableAll = (entries: readonly SkippedPageEntry[]) =>
    new Map(entries.map((e) => [e.pageId, e.revisionId]));

  it('drops the done entries and counts every remaining failed one', () => {
    const failed = entry(1, 'failed', at(1));
    const savedSince = entry(2, 'failed', at(2));
    const gone = entry(3, 'over_cap', at(3));
    const overCap = entry(4, 'over_cap', at(4));
    const walkable = new Map([
      [failed.pageId, REV_A],
      [savedSince.pageId, REV_B],
      [overCap.pageId, REV_A],
    ]);

    expect(
      planSkippedRun([failed, savedSince, gone, overCap], walkable, false),
    ).toEqual({
      donePageIds: [savedSince.pageId, gone.pageId],
      overCapUntil: null,
      runTotal: 1,
    });
  });

  it('without the opt-in leaves every over_cap entry out', () => {
    const entries = [entry(1, 'over_cap', at(1)), entry(2, 'over_cap', at(2))];

    expect(planSkippedRun(entries, walkableAll(entries), false)).toEqual({
      donePageIds: [],
      overCapUntil: null,
      runTotal: 0,
    });
  });

  it('with the opt-in takes every over_cap entry while there are no more than the limit, up to the newest', () => {
    const entries = [
      entry(2, 'over_cap', at(5)),
      entry(1, 'over_cap', at(3)),
      entry(3, 'failed', at(9)),
    ];

    expect(planSkippedRun(entries, walkableAll(entries), true)).toEqual({
      donePageIds: [],
      overCapUntil: at(5),
      runTotal: 3,
    });
  });

  it('with the opt-in takes only the oldest over_cap entries up to the limit, by skippedAt not by page id', () => {
    // Page ids run against skip order, so taking the lowest ids would pick the wrong ones.
    const count = OVER_CAP_PAGES_PER_RUN + 5;
    const entries = Array.from({ length: count }, (_, i) =>
      entry(count - i, 'over_cap', at(i)),
    );

    const plan = planSkippedRun(entries, walkableAll(entries), true);

    expect(OVER_CAP_PAGES_PER_RUN).toBe(100);
    expect(plan).toEqual({
      donePageIds: [],
      overCapUntil: at(OVER_CAP_PAGES_PER_RUN - 1),
      runTotal: OVER_CAP_PAGES_PER_RUN,
    });
  });

  it('with the opt-in counts the limit after the done entries are dropped', () => {
    const doneOldest = entry(999, 'over_cap', at(0));
    const rest = Array.from({ length: OVER_CAP_PAGES_PER_RUN }, (_, i) =>
      entry(i + 1, 'over_cap', at(i + 1)),
    );

    const plan = planSkippedRun([doneOldest, ...rest], walkableAll(rest), true);

    expect(plan).toEqual({
      donePageIds: [doneOldest.pageId],
      overCapUntil: at(OVER_CAP_PAGES_PER_RUN),
      runTotal: OVER_CAP_PAGES_PER_RUN,
    });
  });

  it('with the opt-in and no over_cap entry fixes no over-cap bound', () => {
    const entries = [entry(1, 'failed', at(1))];

    expect(planSkippedRun(entries, walkableAll(entries), true)).toEqual({
      donePageIds: [],
      overCapUntil: null,
      runTotal: 1,
    });
  });
});

describe('skippedRunWorkSet', () => {
  const startedAt = at(10);

  it.each<[string, boolean, SkippedPageEntry, Date | null]>([
    [
      'a failed entry from before the run',
      true,
      entry(1, 'failed', at(9)),
      null,
    ],
    [
      'a failed entry the run recorded again',
      false,
      entry(1, 'failed', at(11)),
      null,
    ],
    [
      'an over_cap entry without the opt-in',
      false,
      entry(1, 'over_cap', at(1)),
      null,
    ],
    [
      'an over_cap entry up to the bound',
      true,
      entry(1, 'over_cap', at(5)),
      at(5),
    ],
    [
      'an over_cap entry past the bound',
      false,
      entry(1, 'over_cap', at(6)),
      at(5),
    ],
    // A page the run indexed with no cap that then failed comes back as `failed`.
    [
      'a failed entry the run recorded, with the opt-in',
      false,
      entry(1, 'failed', at(11)),
      at(5),
    ],
  ])('%s is in the set: %s', (_case, included, e, overCapUntil) => {
    expect(
      skippedRunWorkSet([e], {
        skippedRunStartedAt: startedAt,
        skippedRunOverCapUntil: overCapUntil,
      }),
    ).toEqual(included ? [e] : []);
  });

  it('lists the set in page id order, the order the walk takes', () => {
    const entries = [
      entry(3, 'failed', at(1)),
      entry(1, 'over_cap', at(2)),
      entry(2, 'failed', at(3)),
    ];

    expect(
      skippedRunWorkSet(entries, {
        skippedRunStartedAt: startedAt,
        skippedRunOverCapUntil: at(2),
      }).map((e) => e.pageId),
    ).toEqual([pageId(1), pageId(2), pageId(3)]);
  });
});

describe('the changes merged at a checkpoint', () => {
  it('are empty before any page', () => {
    expect(toSkippedEntriesMerge(NO_SKIPPED_PAGE_CHANGES)).toEqual({
      removedPageIds: [],
      recorded: [],
    });
  });

  it('remove an indexed page and record a skipped one, in walk order', () => {
    let changes = NO_SKIPPED_PAGE_CHANGES;
    changes = withPageSkipped(changes, pageId(1), REV_A, 'over_cap');
    changes = withPageIndexed(changes, pageId(2));
    changes = withPageSkipped(changes, pageId(3), null, 'failed');

    expect(toSkippedEntriesMerge(changes)).toEqual({
      removedPageIds: [pageId(2)],
      recorded: [
        { pageId: pageId(1), revisionId: REV_A, reason: 'over_cap' },
        { pageId: pageId(3), revisionId: null, reason: 'failed' },
      ],
    });
  });

  it('keep only the latest outcome of a page walked twice', () => {
    let changes = NO_SKIPPED_PAGE_CHANGES;
    changes = withPageSkipped(changes, pageId(1), REV_A, 'failed');
    changes = withPageIndexed(changes, pageId(1));
    changes = withPageIndexed(changes, pageId(2));
    changes = withPageSkipped(changes, pageId(2), REV_B, 'over_cap');

    expect(toSkippedEntriesMerge(changes)).toEqual({
      removedPageIds: [pageId(1)],
      recorded: [{ pageId: pageId(2), revisionId: REV_B, reason: 'over_cap' }],
    });
  });

  it('leave the changes they were built from untouched', () => {
    const before = withPageIndexed(NO_SKIPPED_PAGE_CHANGES, pageId(1));

    withPageSkipped(before, pageId(2), REV_A, 'failed');

    expect(toSkippedEntriesMerge(before)).toEqual({
      removedPageIds: [pageId(1)],
      recorded: [],
    });
  });
});
