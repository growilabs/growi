import type { StringEdit } from '@growi/core/dist/utils';

import type {
  CreatableOperationType,
  OperationStatus,
} from '~/features/change-proposal/interfaces';

import type { HoldReason } from './held-draft';

// Upper bound of the original operation keys in the chat API input `proposalBase`.
export const MAX_PROPOSAL_BASE_KEYS = 100;

export type ProposeChangesToolInput = {
  readonly summary: string;
  readonly operations: readonly (
    | {
        readonly type: 'edit';
        readonly pageId?: string;
        readonly pagePath?: string;
        readonly edits: readonly StringEdit[];
      }
    | { readonly type: 'create'; readonly path: string; readonly body: string }
    | {
        readonly type: 'move';
        readonly pageId?: string;
        readonly pagePath?: string;
        readonly toPath: string;
      }
  )[];
};

export type ProposeRejectionCode =
  | 'empty-operations'
  | 'multiple-move-operations'
  | 'edit-of-created-page'
  | 'empty-create-body'
  | 'duplicate-create-path'
  | 'target-unavailable'
  | 'operation-type-disabled'
  | 'body-too-large'
  | 'edit-failed'
  | 'shrinks-too-much'
  | 'empty-result'
  | 'too-many-proposals-in-run'
  | 'core-input-rejected'
  | 'feature-disabled'
  | 'daily-limit-reached'
  | 'base-revision-changed'
  | 'user-not-allowed'
  | 'based-on-unavailable'
  | 'based-on-operation-not-eligible'
  | 'core-unexpected-error';

// Stored in the chat memory and read by the chat UI, so it never carries page bodies.
export type ProposeChangesToolOutput =
  | {
      readonly result: 'proposed';
      readonly proposalId: string;
      // in the order the operations were passed to core
      readonly operations: readonly {
        readonly key: string;
        readonly type: CreatableOperationType;
        readonly path: string;
        readonly status: OperationStatus;
      }[];
    }
  | {
      readonly result: 'held';
      readonly draftId: string;
      readonly reasons: readonly HoldReason[];
      readonly operations: readonly {
        readonly type: CreatableOperationType;
        readonly path: string;
        readonly isAiSuggestion: boolean;
      }[];
    }
  | {
      readonly result: 'rejected';
      readonly code: ProposeRejectionCode;
      readonly operationIndex?: number;
      readonly detail?: string;
    }
  | { readonly result: 'context_error'; readonly reason: string };
