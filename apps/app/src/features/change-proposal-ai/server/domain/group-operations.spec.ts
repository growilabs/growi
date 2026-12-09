import type { RawOperation } from './group-operations';
import { groupOperations } from './group-operations';

const edit = (
  target: { pageId: string } | { path: string },
  ...pairs: [string, string][]
): RawOperation => ({
  type: 'edit',
  target,
  edits: pairs.map(([oldString, newString]) => ({ oldString, newString })),
});

describe('groupOperations', () => {
  it('concatenates edits to the same page into one operation in written order', () => {
    const result = groupOperations([
      edit({ path: '/a' }, ['1', '2']),
      edit({ path: '/a' }, ['3', '4'], ['5', '6']),
    ]);
    expect(result).toMatchObject({
      ok: true,
      operations: [edit({ path: '/a' }, ['1', '2'], ['3', '4'], ['5', '6'])],
    });
  });

  it('keeps the merged edit at the position of the first edit to that page', () => {
    const create: RawOperation = { type: 'create', path: '/new', body: 'x' };
    const result = groupOperations([
      edit({ path: '/a' }, ['1', '2']),
      create,
      edit({ path: '/a' }, ['3', '4']),
      edit({ path: '/b' }, ['5', '6']),
    ]);
    expect(result).toMatchObject({
      ok: true,
      operations: [
        edit({ path: '/a' }, ['1', '2'], ['3', '4']),
        create,
        edit({ path: '/b' }, ['5', '6']),
      ],
    });
  });

  it('does not merge edits whose targets are different page references', () => {
    const ops = [
      edit({ path: '/a' }, ['1', '2']),
      edit({ pageId: 'abc' }, ['3', '4']),
    ];
    expect(groupOperations(ops)).toMatchObject({ ok: true, operations: ops });
  });

  it('merges edits that share the same pageId', () => {
    const result = groupOperations([
      edit({ pageId: 'abc' }, ['1', '2']),
      edit({ pageId: 'abc' }, ['3', '4']),
    ]);
    expect(result).toMatchObject({
      ok: true,
      operations: [edit({ pageId: 'abc' }, ['1', '2'], ['3', '4'])],
    });
  });

  it('passes a single move and a single create through unchanged', () => {
    const ops: RawOperation[] = [
      { type: 'move', target: { path: '/a' }, toPath: '/b' },
      { type: 'create', path: '/c', body: 'hello' },
    ];
    expect(groupOperations(ops)).toMatchObject({ ok: true, operations: ops });
  });

  it('refuses an empty operation list', () => {
    expect(groupOperations([])).toEqual({
      ok: false,
      rejection: { code: 'empty-operations' },
    });
  });

  it('refuses two or more move operations', () => {
    expect(
      groupOperations([
        { type: 'move', target: { path: '/a' }, toPath: '/b' },
        { type: 'move', target: { path: '/c' }, toPath: '/d' },
      ]),
    ).toEqual({ ok: false, rejection: { code: 'multiple-move-operations' } });
  });

  it('refuses an edit to a page that is created in the same call, reporting the edit index', () => {
    expect(
      groupOperations([
        { type: 'create', path: '/new', body: 'x' },
        edit({ path: '/new' }, ['1', '2']),
      ]),
    ).toEqual({
      ok: false,
      rejection: { code: 'edit-of-created-page', operationIndex: 1 },
    });
  });

  it('refuses an edit to a created page even when the edit is written before the create', () => {
    expect(
      groupOperations([
        edit({ path: '/new' }, ['1', '2']),
        { type: 'create', path: '/new', body: 'x' },
      ]),
    ).toEqual({
      ok: false,
      rejection: { code: 'edit-of-created-page', operationIndex: 0 },
    });
  });

  it('refuses a create with an empty body, reporting its index', () => {
    expect(
      groupOperations([
        edit({ path: '/a' }, ['1', '2']),
        { type: 'create', path: '/new', body: '' },
      ]),
    ).toEqual({
      ok: false,
      rejection: { code: 'empty-create-body', operationIndex: 1 },
    });
  });

  it('refuses two creates to the same path, reporting the index of the second', () => {
    expect(
      groupOperations([
        { type: 'create', path: '/new', body: 'a' },
        { type: 'create', path: '/new', body: 'b' },
      ]),
    ).toEqual({
      ok: false,
      rejection: { code: 'duplicate-create-path', operationIndex: 1 },
    });
  });

  it('reports, for each grouped operation, the input index of the first operation that produced it', () => {
    const result = groupOperations([
      edit({ path: '/a' }, ['1', '2']),
      edit({ path: '/b' }, ['3', '4']),
      edit({ path: '/a' }, ['5', '6']),
    ]);
    expect(result).toMatchObject({ ok: true, sourceIndexes: [0, 1] });
  });

  it('keeps the own input index for a create and a move', () => {
    const result = groupOperations([
      edit({ path: '/a' }, ['1', '2']),
      { type: 'create', path: '/new', body: 'x' },
      edit({ path: '/a' }, ['3', '4']),
      { type: 'move', target: { path: '/b' }, toPath: '/c' },
    ]);
    expect(result).toMatchObject({ ok: true, sourceIndexes: [0, 1, 3] });
  });
});
