import type { UserText } from './user-specified-targets';
import {
  isSpecifiedPage,
  isSpecifiedPlacement,
} from './user-specified-targets';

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

const isUserSpecified = (target: TargetFacts, text: UserText): boolean => {
  switch (target.type) {
    case 'edit':
      return isSpecifiedPage(target.page, text);
    case 'create':
      return isSpecifiedPlacement(target.path, text);
    case 'move':
      return (
        isSpecifiedPage(target.page, text) &&
        isSpecifiedPlacement(target.toPath, text)
      );
  }
};

export const classifyWriteTargets = (
  targets: readonly TargetFacts[],
  text: UserText,
): readonly { readonly isAiSuggestion: boolean }[] =>
  targets.map((target) => ({ isAiSuggestion: !isUserSpecified(target, text) }));
