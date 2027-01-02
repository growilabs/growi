import type { HoldReason } from '../../interfaces';

export type ProposalRoute =
  | { readonly route: 'create' }
  | {
      readonly route: 'hold';
      readonly reasons: readonly HoldReason[];
      readonly aiSuggestedIndices: readonly number[];
      readonly narrowerReadPageIds: readonly string[];
    };

export const decideProposalRoute = (input: {
  readonly classifications: readonly { readonly isAiSuggestion: boolean }[];
  readonly narrowerReadPageIdsPerOperation: readonly (readonly string[])[];
  readonly isReadRecordComplete: boolean;
}): ProposalRoute => {
  const aiSuggestedIndices = input.classifications.flatMap((c, index) =>
    c.isAiSuggestion ? [index] : [],
  );
  const narrowerReadPageIds = [
    ...new Set(input.narrowerReadPageIdsPerOperation.flat()),
  ];

  // Order follows the HoldReason declaration order
  const reasons: HoldReason[] = [];
  if (aiSuggestedIndices.length > 0) {
    reasons.push('ai-suggested-target');
  }
  if (narrowerReadPageIds.length > 0) {
    reasons.push('narrower-read');
  }
  if (!input.isReadRecordComplete) {
    reasons.push('read-record-incomplete');
  }

  if (reasons.length === 0) {
    return { route: 'create' };
  }
  return { route: 'hold', reasons, aiSuggestedIndices, narrowerReadPageIds };
};
