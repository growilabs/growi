import type { StringEdit } from '@growi/core/dist/utils';

export type PageRef = { readonly pageId: string } | { readonly path: string };

// Operations as the AI sent them, before page lookup
export type RawOperation =
  | {
      readonly type: 'edit';
      readonly target: PageRef;
      readonly edits: readonly StringEdit[];
    }
  | { readonly type: 'create'; readonly path: string; readonly body: string }
  | {
      readonly type: 'move';
      readonly target: PageRef;
      readonly toPath: string;
    };

export type GroupRejection =
  | { readonly code: 'empty-operations' }
  | { readonly code: 'multiple-move-operations' }
  | { readonly code: 'edit-of-created-page'; readonly operationIndex: number }
  | { readonly code: 'empty-create-body'; readonly operationIndex: number }
  | { readonly code: 'duplicate-create-path'; readonly operationIndex: number };

export type GroupOperationsResult =
  | { readonly ok: true; readonly operations: readonly RawOperation[] }
  | { readonly ok: false; readonly rejection: GroupRejection };

// Merges edits that share the same PageRef key; resolved-id duplicates are merged again after lookup.
export const groupOperations = (
  ops: readonly RawOperation[],
): GroupOperationsResult => {
  throw new Error('not implemented: groupOperations');
};
