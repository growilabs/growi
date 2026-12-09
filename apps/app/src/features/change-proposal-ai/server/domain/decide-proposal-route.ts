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
  throw new Error('not implemented: decideProposalRoute');
};
