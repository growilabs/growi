import type { UserText } from './user-specified-targets';

export type TargetFacts =
  | {
      readonly type: 'edit';
      readonly page: { readonly id: string; readonly path: string };
    }
  | { readonly type: 'create'; readonly path: string }
  | {
      readonly type: 'move';
      readonly page: { readonly id: string; readonly path: string };
      readonly toPath: string;
    };

export const classifyWriteTargets = (
  targets: readonly TargetFacts[],
  text: UserText,
): readonly { readonly isAiSuggestion: boolean }[] => {
  throw new Error('not implemented: classifyWriteTargets');
};
