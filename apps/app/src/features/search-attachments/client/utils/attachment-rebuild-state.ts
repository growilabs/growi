export type AttachmentRebuildState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'requested' }
  | { readonly phase: 'pagePhase' }
  | {
      readonly phase: 'attachmentPhase';
      readonly count: number;
      readonly totalCount: number;
    }
  | {
      readonly phase: 'completed';
      readonly count: number;
      readonly totalCount: number;
    }
  // notify=false when the page phase failed (the existing hook already reported it)
  | { readonly phase: 'failed'; readonly notify: boolean }
  | { readonly phase: 'busyElsewhere' };

export type AttachmentRebuildEvent =
  | { readonly type: 'start' }
  | { readonly type: 'accepted' }
  | { readonly type: 'conflict' }
  | { readonly type: 'requestFailed' }
  | { readonly type: 'pageFailed' }
  | { readonly type: 'pageFinished' }
  | {
      readonly type: 'attachmentProgress';
      readonly count: number;
      readonly totalCount: number;
    }
  | {
      readonly type: 'attachmentFinished';
      readonly count: number;
      readonly totalCount: number;
    }
  | { readonly type: 'attachmentFailed' };

export const attachmentRebuildReducer = (
  state: AttachmentRebuildState,
  event: AttachmentRebuildEvent,
): AttachmentRebuildState => {
  switch (event.type) {
    case 'start':
      return state.phase === 'idle' ||
        state.phase === 'completed' ||
        state.phase === 'failed'
        ? { phase: 'requested' }
        : state;
    case 'accepted':
      return state.phase === 'requested' ? { phase: 'pagePhase' } : state;
    case 'conflict':
      return state.phase === 'requested' ? { phase: 'busyElsewhere' } : state;
    case 'requestFailed':
      return state.phase === 'requested' ? { phase: 'idle' } : state;
    case 'pageFailed':
      return state.phase === 'pagePhase'
        ? { phase: 'failed', notify: false }
        : state;
    case 'pageFinished':
      return state.phase === 'pagePhase'
        ? { phase: 'attachmentPhase', count: 0, totalCount: 0 }
        : state;
    case 'attachmentProgress':
      // A rebuild started elsewhere only shows up as attachment phase progress
      return state.phase === 'requested' || state.phase === 'pagePhase'
        ? state
        : {
            phase: 'attachmentPhase',
            count: event.count,
            totalCount: event.totalCount,
          };
    case 'attachmentFinished':
      if (state.phase === 'attachmentPhase') {
        return {
          phase: 'completed',
          count: event.count,
          totalCount: event.totalCount,
        };
      }
      return state.phase === 'busyElsewhere' ? { phase: 'idle' } : state;
    case 'attachmentFailed':
      if (state.phase === 'attachmentPhase') {
        return { phase: 'failed', notify: true };
      }
      if (state.phase === 'pagePhase') {
        return { phase: 'failed', notify: false };
      }
      return state.phase === 'busyElsewhere' ? { phase: 'idle' } : state;
  }
};

export const isAttachmentRebuildRunning = (
  state: AttachmentRebuildState,
): boolean =>
  state.phase === 'requested' ||
  state.phase === 'pagePhase' ||
  state.phase === 'attachmentPhase' ||
  state.phase === 'busyElsewhere';
