import type {
  RawFullEditInput,
  RawOperationInput,
} from '~/features/change-proposal/interfaces';

// The AI chat edits only by string replacements
export type RawOperation = Exclude<RawOperationInput, RawFullEditInput>;

export * from './check-ai-edit-body';
export * from './classify-write-targets';
export * from './compare-audience';
export * from './decide-proposal-route';
export * from './user-specified-targets';
