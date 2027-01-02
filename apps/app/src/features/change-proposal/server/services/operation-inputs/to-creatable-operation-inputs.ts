import type {
  CreatableOperationInput,
  ResolvedOperationInput,
} from '../../../interfaces';

const toCreatableOperationInput = (
  op: ResolvedOperationInput,
): CreatableOperationInput => {
  switch (op.type) {
    case 'edit':
      return {
        type: 'edit',
        pageId: op.page.id,
        baseRevisionId: op.baseRevisionId,
        body: op.body,
      };
    case 'create':
      return { type: 'create', path: op.path, body: op.body };
    case 'move':
      return {
        type: 'move',
        pageId: op.page.id,
        fromPath: op.page.path,
        toPath: op.toPath,
      };
  }
};

export const toCreatableOperationInputs = (
  ops: readonly ResolvedOperationInput[],
): CreatableOperationInput[] => ops.map(toCreatableOperationInput);
