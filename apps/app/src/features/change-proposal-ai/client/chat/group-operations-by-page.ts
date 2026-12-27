import type { OperationView } from '~/features/change-proposal/interfaces';

export type OperationPageRow = {
  readonly rowKey: string;
  readonly operations: readonly OperationView[];
  readonly operationKeys: readonly string[];
};

// A created page has no id until it is applied, so it is keyed by its path; a page
// core can no longer show falls back to its recorded path, then to the operation.
const rowKeyOf = (operation: OperationView): string => {
  if (operation.type !== 'create' && operation.page != null) {
    return `page:${operation.page.id}`;
  }
  if (operation.type === 'create' && operation.path != null) {
    return `create:${operation.path}`;
  }
  const path = operation.path ?? operation.fromPath;
  return path == null ? `operation:${operation.key}` : `path:${path}`;
};

export const groupOperationsByPage = (
  operations: readonly OperationView[],
): readonly OperationPageRow[] => {
  const rows = new Map<string, OperationView[]>();
  for (const operation of operations) {
    const rowKey = rowKeyOf(operation);
    const row = rows.get(rowKey);
    if (row == null) {
      rows.set(rowKey, [operation]);
    } else {
      row.push(operation);
    }
  }
  return Array.from(rows, ([rowKey, rowOperations]) => ({
    rowKey,
    operations: rowOperations,
    operationKeys: rowOperations.map((operation) => operation.key),
  }));
};
