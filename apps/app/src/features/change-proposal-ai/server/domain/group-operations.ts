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
  | {
      readonly ok: true;
      readonly operations: readonly RawOperation[];
      // sourceIndexes[i] is the input index of the first operation that produced operations[i]
      readonly sourceIndexes: readonly number[];
    }
  | { readonly ok: false; readonly rejection: GroupRejection };

export const pageRefKey = (ref: PageRef): string =>
  'pageId' in ref ? `id:${ref.pageId}` : `path:${ref.path}`;

// Merges edits that share the same PageRef key; resolved-id duplicates are merged again after lookup.
// operationIndex in a rejection is the index in the input list.
export const groupOperations = (
  ops: readonly RawOperation[],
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

  // Each slot is either a pass-through operation or an edit group whose edit lists are
  // collected locally and frozen into one operation at the end.
  type Slot =
    | {
        readonly kind: 'single';
        readonly op: RawOperation;
        readonly source: number;
      }
    | {
        readonly kind: 'edit-group';
        readonly target: PageRef;
        readonly edits: StringEdit[];
        readonly source: number;
      };
  const slots: Slot[] = [];
  const editGroupByKey = new Map<
    string,
    Extract<Slot, { kind: 'edit-group' }>
  >();
  for (const [operationIndex, op] of ops.entries()) {
    if (op.type !== 'edit') {
      slots.push({ kind: 'single', op, source: operationIndex });
      continue;
    }
    if ('path' in op.target && createdPaths.has(op.target.path)) {
      return {
        ok: false,
        rejection: { code: 'edit-of-created-page', operationIndex },
      };
    }
    const key = pageRefKey(op.target);
    const group = editGroupByKey.get(key);
    if (group == null) {
      const created: Extract<Slot, { kind: 'edit-group' }> = {
        kind: 'edit-group',
        target: op.target,
        edits: [...op.edits],
        source: operationIndex,
      };
      editGroupByKey.set(key, created);
      slots.push(created);
    } else {
      group.edits.push(...op.edits);
    }
  }

  return {
    ok: true,
    operations: slots.map(
      (slot): RawOperation =>
        slot.kind === 'single'
          ? slot.op
          : { type: 'edit', target: slot.target, edits: slot.edits },
    ),
    sourceIndexes: slots.map((slot) => slot.source),
  };
};
