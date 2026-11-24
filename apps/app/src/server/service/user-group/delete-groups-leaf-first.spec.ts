import { mock } from 'vitest-mock-extended';

import {
  deleteGroupsLeafFirst,
  partitionLeafFirst,
} from './delete-groups-leaf-first';

const group = (id: string, parentId: string | null = null) => ({
  id,
  parentId,
});

describe('partitionLeafFirst', () => {
  it('returns no batches for an empty set', () => {
    expect(partitionLeafFirst([])).toEqual([]);
  });

  it('puts every group of a flat set in one batch', () => {
    const batches = partitionLeafFirst([group('a'), group('b')]);

    expect(batches).toEqual([[group('a'), group('b')]]);
  });

  it('orders a chain deepest first', () => {
    const batches = partitionLeafFirst([
      group('root'),
      group('child', 'root'),
      group('grandchild', 'child'),
    ]);

    expect(batches.map((batch) => batch.map((g) => g.id))).toEqual([
      ['grandchild'],
      ['child'],
      ['root'],
    ]);
  });

  it('groups siblings of the same depth into one batch regardless of input order', () => {
    const batches = partitionLeafFirst([
      group('c2', 'root'),
      group('root'),
      group('c1', 'root'),
    ]);

    expect(batches.map((batch) => batch.map((g) => g.id))).toEqual([
      ['c2', 'c1'],
      ['root'],
    ]);
  });

  it('treats a group whose parent is outside the set as a root', () => {
    const batches = partitionLeafFirst([
      group('orphan', 'outside'),
      group('child', 'orphan'),
    ]);

    expect(batches.map((batch) => batch.map((g) => g.id))).toEqual([
      ['child'],
      ['orphan'],
    ]);
  });

  it('terminates on a parent cycle', () => {
    const batches = partitionLeafFirst([group('a', 'b'), group('b', 'a')]);

    expect(
      batches
        .flat()
        .map((g) => g.id)
        .sort(),
    ).toEqual(['a', 'b']);
  });
});

describe('deleteGroupsLeafFirst', () => {
  it('never deletes a parent before its children and sums the deleted counts', async () => {
    const deleted: string[][] = [];
    const delegate = mock<Parameters<typeof deleteGroupsLeafFirst>[0]>();
    delegate.deleteMany.mockImplementation(async ({ where }) => {
      deleted.push(where.id.in);
      return { count: where.id.in.length };
    });

    const result = await deleteGroupsLeafFirst(delegate, [
      group('root'),
      group('child', 'root'),
      group('grandchild', 'child'),
    ]);

    expect(deleted).toEqual([['grandchild'], ['child'], ['root']]);
    expect(result).toEqual({ deletedCount: 3 });
  });
});
