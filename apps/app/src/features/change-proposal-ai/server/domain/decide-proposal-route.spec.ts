import { decideProposalRoute } from './decide-proposal-route';

const base = {
  classifications: [{ isAiSuggestion: false }, { isAiSuggestion: false }],
  narrowerReadPageIdsPerOperation: [[], []] as readonly (readonly string[])[],
  isReadRecordComplete: true,
};

describe('decideProposalRoute', () => {
  it('creates when there is no reason to hold', () => {
    expect(decideProposalRoute(base)).toEqual({ route: 'create' });
  });

  it('holds for an AI-suggested operation alone and reports its indices', () => {
    expect(
      decideProposalRoute({
        ...base,
        classifications: [{ isAiSuggestion: false }, { isAiSuggestion: true }],
      }),
    ).toEqual({
      route: 'hold',
      reasons: ['ai-suggested-target'],
      aiSuggestedIndices: [1],
      narrowerReadPageIds: [],
    });
  });

  it('holds for a narrower read page alone and de-duplicates page ids', () => {
    expect(
      decideProposalRoute({
        ...base,
        narrowerReadPageIdsPerOperation: [['p1', 'p2'], ['p2']],
      }),
    ).toEqual({
      route: 'hold',
      reasons: ['narrower-read'],
      aiSuggestedIndices: [],
      narrowerReadPageIds: ['p1', 'p2'],
    });
  });

  it('holds for an incomplete read record alone', () => {
    expect(
      decideProposalRoute({ ...base, isReadRecordComplete: false }),
    ).toEqual({
      route: 'hold',
      reasons: ['read-record-incomplete'],
      aiSuggestedIndices: [],
      narrowerReadPageIds: [],
    });
  });

  it('lists every applicable reason in a fixed order', () => {
    expect(
      decideProposalRoute({
        classifications: [{ isAiSuggestion: true }, { isAiSuggestion: true }],
        narrowerReadPageIdsPerOperation: [['p1'], []],
        isReadRecordComplete: false,
      }),
    ).toEqual({
      route: 'hold',
      reasons: [
        'ai-suggested-target',
        'narrower-read',
        'read-record-incomplete',
      ],
      aiSuggestedIndices: [0, 1],
      narrowerReadPageIds: ['p1'],
    });
  });

  it('lists two reasons together in the same order', () => {
    expect(
      decideProposalRoute({
        ...base,
        narrowerReadPageIdsPerOperation: [[], ['p9']],
        isReadRecordComplete: false,
      }),
    ).toMatchObject({
      reasons: ['narrower-read', 'read-record-incomplete'],
    });
    expect(
      decideProposalRoute({
        ...base,
        classifications: [{ isAiSuggestion: true }, { isAiSuggestion: false }],
        isReadRecordComplete: false,
      }),
    ).toMatchObject({
      reasons: ['ai-suggested-target', 'read-record-incomplete'],
    });
  });
});
