import {
  type AttachmentRebuildEvent,
  type AttachmentRebuildState,
  attachmentRebuildReducer,
  isAttachmentRebuildRunning,
} from './attachment-rebuild-state';

const idle: AttachmentRebuildState = { phase: 'idle' };
const requested: AttachmentRebuildState = { phase: 'requested' };
const pagePhase: AttachmentRebuildState = { phase: 'pagePhase' };
const attachmentPhase: AttachmentRebuildState = {
  phase: 'attachmentPhase',
  count: 3,
  totalCount: 10,
};
const completed: AttachmentRebuildState = {
  phase: 'completed',
  count: 10,
  totalCount: 10,
};
const failedNotified: AttachmentRebuildState = {
  phase: 'failed',
  notify: true,
};
const failedSilent: AttachmentRebuildState = { phase: 'failed', notify: false };
const busyElsewhere: AttachmentRebuildState = { phase: 'busyElsewhere' };

const progress: AttachmentRebuildEvent = {
  type: 'attachmentProgress',
  count: 4,
  totalCount: 10,
};
const finished: AttachmentRebuildEvent = {
  type: 'attachmentFinished',
  count: 10,
  totalCount: 10,
};

describe('attachmentRebuildReducer', () => {
  test.each<
    [
      string,
      AttachmentRebuildState,
      AttachmentRebuildEvent,
      AttachmentRebuildState,
    ]
  >([
    ['idle + start', idle, { type: 'start' }, requested],
    ['completed + start', completed, { type: 'start' }, requested],
    ['failed + start', failedNotified, { type: 'start' }, requested],
    ['requested + accepted', requested, { type: 'accepted' }, pagePhase],
    ['requested + conflict', requested, { type: 'conflict' }, busyElsewhere],
    ['requested + requestFailed', requested, { type: 'requestFailed' }, idle],
    [
      'pagePhase + pageFinished',
      pagePhase,
      { type: 'pageFinished' },
      { phase: 'attachmentPhase', count: 0, totalCount: 0 },
    ],
    ['pagePhase + pageFailed', pagePhase, { type: 'pageFailed' }, failedSilent],
    [
      'attachmentPhase + attachmentProgress',
      attachmentPhase,
      progress,
      { phase: 'attachmentPhase', count: 4, totalCount: 10 },
    ],
    [
      'attachmentPhase + attachmentFinished',
      attachmentPhase,
      finished,
      completed,
    ],
    [
      'attachmentPhase + attachmentFailed',
      attachmentPhase,
      { type: 'attachmentFailed' },
      failedNotified,
    ],
    ['busyElsewhere + attachmentFinished', busyElsewhere, finished, idle],
    [
      'busyElsewhere + attachmentFailed',
      busyElsewhere,
      { type: 'attachmentFailed' },
      idle,
    ],
  ])('%s', (_name, state, event, expected) => {
    expect(attachmentRebuildReducer(state, event)).toEqual(expected);
  });

  test('does not notify for the attachmentFailed that follows a page phase failure', () => {
    const afterPageFailed = attachmentRebuildReducer(pagePhase, {
      type: 'pageFailed',
    });
    const next = attachmentRebuildReducer(afterPageFailed, {
      type: 'attachmentFailed',
    });
    expect(next).toEqual({ phase: 'failed', notify: false });
  });

  test('does not notify when attachmentFailed arrives while still in the page phase', () => {
    expect(
      attachmentRebuildReducer(pagePhase, { type: 'attachmentFailed' }),
    ).toEqual(failedSilent);
  });

  test('returns to idle on the end event after a 409 so the operation can be started again', () => {
    const afterConflict = attachmentRebuildReducer(requested, {
      type: 'conflict',
    });
    const next = attachmentRebuildReducer(afterConflict, finished);
    expect(next).toEqual(idle);
    expect(isAttachmentRebuildRunning(next)).toBe(false);
  });

  test.each<[string, AttachmentRebuildState]>([
    ['idle', idle],
    ['completed', completed],
    ['failed', failedNotified],
    ['busyElsewhere', busyElsewhere],
  ])('a rebuild started elsewhere becomes running on attachmentProgress in %s', (_name, state) => {
    const next = attachmentRebuildReducer(state, progress);
    expect(next).toEqual({
      phase: 'attachmentPhase',
      count: 4,
      totalCount: 10,
    });
    expect(isAttachmentRebuildRunning(next)).toBe(true);
  });

  test('an externally started rebuild then completes or fails like one started here', () => {
    const running = attachmentRebuildReducer(idle, progress);
    expect(attachmentRebuildReducer(running, finished)).toEqual(completed);
    expect(
      attachmentRebuildReducer(running, { type: 'attachmentFailed' }),
    ).toEqual(failedNotified);
  });

  test.each<[string, AttachmentRebuildState]>([
    ['requested', requested],
    ['pagePhase', pagePhase],
  ])('attachmentProgress in %s does not change the state', (_name, state) => {
    expect(attachmentRebuildReducer(state, progress)).toEqual(state);
  });

  test.each<[string, AttachmentRebuildState, AttachmentRebuildEvent]>([
    ['start while running', attachmentPhase, { type: 'start' }],
    ['start while busyElsewhere', busyElsewhere, { type: 'start' }],
    ['accepted in idle', idle, { type: 'accepted' }],
    ['attachmentFinished in idle', idle, finished],
    ['attachmentFailed in idle', idle, { type: 'attachmentFailed' }],
    ['attachmentFailed in failed', failedSilent, { type: 'attachmentFailed' }],
    ['pageFailed in attachmentPhase', attachmentPhase, { type: 'pageFailed' }],
  ])('ignores %s', (_name, state, event) => {
    expect(attachmentRebuildReducer(state, event)).toEqual(state);
  });
});

describe('isAttachmentRebuildRunning', () => {
  test.each<[AttachmentRebuildState, boolean]>([
    [idle, false],
    [requested, true],
    [pagePhase, true],
    [attachmentPhase, true],
    [completed, false],
    [failedNotified, false],
    [busyElsewhere, true],
  ])('%j -> %s', (state, expected) => {
    expect(isAttachmentRebuildRunning(state)).toBe(expected);
  });
});
