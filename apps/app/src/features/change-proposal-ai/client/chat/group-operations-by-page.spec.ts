import type { OperationView } from '~/features/change-proposal/interfaces';

import { groupOperationsByPage } from './group-operations-by-page';

const editOf = (key: string, pageId: string, path: string): OperationView => ({
  key,
  type: 'edit',
  status: 'pending',
  page: { id: pageId, path },
  path,
  baseRevisionId: `rev-${key}`,
});

const moveOf = (
  key: string,
  pageId: string,
  path: string,
  toPath: string,
): OperationView => ({
  key,
  type: 'move',
  status: 'pending',
  page: { id: pageId, path },
  fromPath: path,
  toPath,
});

const createOf = (key: string, path: string): OperationView => ({
  key,
  type: 'create',
  status: 'pending',
  path,
});

describe('groupOperationsByPage', () => {
  it('puts the operations on one page into one row with their keys', () => {
    const rows = groupOperationsByPage([
      editOf('k1', 'p1', '/a'),
      moveOf('k2', 'p1', '/a', '/b'),
    ]);

    expect(rows).toHaveLength(1);
    expect(rows[0].operationKeys).toEqual(['k1', 'k2']);
    expect(rows[0].operations.map((op) => op.key)).toEqual(['k1', 'k2']);
  });

  it('keeps one row per page in the order the pages first appear', () => {
    const rows = groupOperationsByPage([
      editOf('k1', 'p1', '/a'),
      createOf('k2', '/new'),
      editOf('k3', 'p2', '/c'),
      editOf('k4', 'p1', '/a'),
    ]);

    expect(rows.map((row) => row.operationKeys)).toEqual([
      ['k1', 'k4'],
      ['k2'],
      ['k3'],
    ]);
  });

  it('keeps a created page apart from an existing page with the same path', () => {
    const rows = groupOperationsByPage([
      editOf('k1', 'p1', '/same'),
      createOf('k2', '/same'),
    ]);

    expect(rows.map((row) => row.operationKeys)).toEqual([['k1'], ['k2']]);
  });

  it('gives each row a distinct key', () => {
    const rows = groupOperationsByPage([
      editOf('k1', 'p1', '/a'),
      createOf('k2', '/b'),
      editOf('k3', 'p3', '/c'),
    ]);

    expect(new Set(rows.map((row) => row.rowKey)).size).toBe(3);
  });

  it('returns no rows for no operations', () => {
    expect(groupOperationsByPage([])).toEqual([]);
  });
});
