import type {
  PageRef,
  RawOperationInput,
} from '../../../interfaces/operation-inputs';

export type GroupRejection =
  | { readonly code: 'empty-operations' }
  | { readonly code: 'multiple-move-operations' }
  | { readonly code: 'edit-of-created-page'; readonly operationIndex: number }
  | { readonly code: 'empty-create-body'; readonly operationIndex: number }
  | { readonly code: 'duplicate-create-path'; readonly operationIndex: number };

export type GroupOperationsResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly rejection: GroupRejection };

export const pageRefKey = (ref: PageRef): string =>
  'pageId' in ref ? `id:${ref.pageId}` : `path:${ref.path}`;

// Checks the combination of operations in one call; edits of one page are merged later,
// by resolved page id, in resolveOperationInputs. operationIndex in a rejection is the index
// in the input list.
export const groupOperations = (
  ops: readonly RawOperationInput[],
): GroupOperationsResult => {
  if (ops.length === 0) {
    return { ok: false, rejection: { code: 'empty-operations' } };
  }

  if (ops.filter((op) => op.type === 'move').length >= 2) {
    return { ok: false, rejection: { code: 'multiple-move-operations' } };
  }

  const createdPaths = new Set<string>();
  for (const [operationIndex, op] of ops.entries()) {
    if (op.type !== 'create') continue;
    if (op.body.length === 0) {
      return {
        ok: false,
        rejection: { code: 'empty-create-body', operationIndex },
      };
    }
    if (createdPaths.has(op.path)) {
      return {
        ok: false,
        rejection: { code: 'duplicate-create-path', operationIndex },
      };
    }
    createdPaths.add(op.path);
  }

  const editOfCreatedIndex = ops.findIndex(
    (op) =>
      op.type === 'edit' &&
      'path' in op.target &&
      createdPaths.has(op.target.path),
  );
  if (editOfCreatedIndex !== -1) {
    return {
      ok: false,
      rejection: {
        code: 'edit-of-created-page',
        operationIndex: editOfCreatedIndex,
      },
    };
  }

  return { ok: true };
};
