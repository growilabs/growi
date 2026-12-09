import type { ChangeproposalairecordsOperations } from '~/generated/prisma/client';

import type { DraftOperation, ResolvedOperation } from './types';

// Record<Union, true> makes the compiler flag a value added to the union but missing here.
const DRAFT_OPERATION_TYPES: Record<ResolvedOperation['type'], true> = {
  edit: true,
  create: true,
  move: true,
};

export const toMember = <T extends string>(
  members: Record<T, true>,
  value: string,
  field: string,
): T => {
  if (!Object.hasOwn(members, value)) {
    throw new Error(`Unknown change proposal AI record ${field}: '${value}'`);
  }
  return value as T;
};

const required = <T>(
  value: T | null | undefined,
  field: string,
  type: string,
): T => {
  if (value == null) {
    throw new Error(`Held ${type} operation is missing '${field}'`);
  }
  return value;
};

const toResolvedOperation = (
  row: ChangeproposalairecordsOperations,
): ResolvedOperation => {
  const type = toMember(DRAFT_OPERATION_TYPES, row.type, 'operation type');
  switch (type) {
    case 'edit': {
      const page = required(row.page, 'page', type);
      return {
        type,
        page: { id: page.id, path: page.path },
        baseRevisionId: required(row.baseRevisionId, 'baseRevisionId', type),
        normalizedBase: required(row.normalizedBase, 'normalizedBase', type),
        body: required(row.body, 'body', type),
      };
    }
    case 'create':
      return {
        type,
        path: required(row.path, 'path', type),
        body: required(row.body, 'body', type),
      };
    case 'move': {
      const page = required(row.page, 'page', type);
      return {
        type,
        page: { id: page.id, path: page.path },
        toPath: required(row.toPath, 'toPath', type),
      };
    }
  }
};

export const toDraftOperation = (
  row: ChangeproposalairecordsOperations,
): DraftOperation => ({
  key: row.key,
  isAiSuggestion: row.isAiSuggestion,
  narrowerReadPageIds: [...row.narrowerReadPageIds],
  ...toResolvedOperation(row),
});

// Inverse of toDraftOperation: fields the operation type does not use are not written.
export const toOperationRow = (
  op: DraftOperation,
): Partial<ChangeproposalairecordsOperations> &
  Pick<
    ChangeproposalairecordsOperations,
    'key' | 'type' | 'isAiSuggestion' | 'narrowerReadPageIds'
  > => {
  const common = {
    key: op.key,
    type: op.type,
    isAiSuggestion: op.isAiSuggestion,
    narrowerReadPageIds: [...op.narrowerReadPageIds],
  };
  switch (op.type) {
    case 'edit':
      return {
        ...common,
        page: { id: op.page.id, path: op.page.path },
        baseRevisionId: op.baseRevisionId,
        normalizedBase: op.normalizedBase,
        body: op.body,
      };
    case 'create':
      return { ...common, path: op.path, body: op.body };
    case 'move':
      return {
        ...common,
        page: { id: op.page.id, path: op.page.path },
        toPath: op.toPath,
      };
  }
};
