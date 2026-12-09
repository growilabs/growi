import type { ChangeproposalairecordsOperations } from '~/generated/prisma/client';

import { toDraftOperation, toOperationRow } from './to-draft-operation';
import type { DraftOperation } from './types';

const PAGE_ID = '65f000000000000000000003';
const REVISION_ID = '65f000000000000000000004';
const NARROWER_PAGE_ID = '65f000000000000000000005';

const emptyRow: ChangeproposalairecordsOperations = {
  key: 'k-0',
  type: 'edit',
  isAiSuggestion: false,
  narrowerReadPageIds: [],
  page: null,
  baseRevisionId: null,
  normalizedBase: null,
  body: null,
  path: null,
  toPath: null,
};

describe('toDraftOperation', () => {
  it('turns an edit row into an edit operation with its page, base and body', () => {
    const draft = toDraftOperation({
      ...emptyRow,
      key: 'k-edit',
      type: 'edit',
      isAiSuggestion: true,
      narrowerReadPageIds: [NARROWER_PAGE_ID],
      page: { id: PAGE_ID, path: '/a' },
      baseRevisionId: REVISION_ID,
      normalizedBase: 'old\n',
      body: 'new\n',
    });

    expect(draft).toStrictEqual({
      key: 'k-edit',
      type: 'edit',
      isAiSuggestion: true,
      narrowerReadPageIds: [NARROWER_PAGE_ID],
      page: { id: PAGE_ID, path: '/a' },
      baseRevisionId: REVISION_ID,
      normalizedBase: 'old\n',
      body: 'new\n',
    });
  });

  it('keeps an empty normalized base of an edit (an empty page is a valid base)', () => {
    const draft = toDraftOperation({
      ...emptyRow,
      page: { id: PAGE_ID, path: '/a' },
      baseRevisionId: REVISION_ID,
      normalizedBase: '',
      body: 'new\n',
    });

    expect(draft).toMatchObject({ type: 'edit', normalizedBase: '' });
  });

  it('turns a create row into a create operation with only its path and body', () => {
    const draft = toDraftOperation({
      ...emptyRow,
      key: 'k-create',
      type: 'create',
      path: '/new',
      body: 'body',
    });

    expect(draft).toStrictEqual({
      key: 'k-create',
      type: 'create',
      isAiSuggestion: false,
      narrowerReadPageIds: [],
      path: '/new',
      body: 'body',
    });
  });

  it('turns a move row into a move operation with its page and destination', () => {
    const draft = toDraftOperation({
      ...emptyRow,
      key: 'k-move',
      type: 'move',
      page: { id: PAGE_ID, path: '/from' },
      toPath: '/to',
    });

    expect(draft).toStrictEqual({
      key: 'k-move',
      type: 'move',
      isAiSuggestion: false,
      narrowerReadPageIds: [],
      page: { id: PAGE_ID, path: '/from' },
      toPath: '/to',
    });
  });

  it.each([
    [
      'edit without page',
      {
        type: 'edit',
        baseRevisionId: REVISION_ID,
        normalizedBase: '',
        body: 'b',
      },
    ],
    [
      'edit without baseRevisionId',
      {
        type: 'edit',
        page: { id: PAGE_ID, path: '/a' },
        normalizedBase: '',
        body: 'b',
      },
    ],
    [
      'edit without normalizedBase',
      {
        type: 'edit',
        page: { id: PAGE_ID, path: '/a' },
        baseRevisionId: REVISION_ID,
        body: 'b',
      },
    ],
    [
      'edit without body',
      {
        type: 'edit',
        page: { id: PAGE_ID, path: '/a' },
        baseRevisionId: REVISION_ID,
        normalizedBase: '',
      },
    ],
    ['create without path', { type: 'create', body: 'b' }],
    ['create without body', { type: 'create', path: '/new' }],
    ['move without page', { type: 'move', toPath: '/to' }],
    [
      'move without toPath',
      { type: 'move', page: { id: PAGE_ID, path: '/from' } },
    ],
  ] satisfies [
    string,
    Partial<ChangeproposalairecordsOperations>,
  ][])('throws for %s', (_, fields) => {
    expect(() => toDraftOperation({ ...emptyRow, ...fields })).toThrow();
  });

  it('throws for an operation type it does not store', () => {
    expect(() =>
      toDraftOperation({
        ...emptyRow,
        type: 'delete-completely',
        page: { id: PAGE_ID, path: '/a' },
      }),
    ).toThrow();
  });
});

describe('toOperationRow', () => {
  it.each<DraftOperation>([
    {
      key: 'k-edit',
      type: 'edit',
      isAiSuggestion: true,
      narrowerReadPageIds: [NARROWER_PAGE_ID],
      page: { id: PAGE_ID, path: '/a' },
      baseRevisionId: REVISION_ID,
      normalizedBase: '',
      body: 'new',
    },
    {
      key: 'k-create',
      type: 'create',
      isAiSuggestion: false,
      narrowerReadPageIds: [],
      path: '/new',
      body: 'body',
    },
    {
      key: 'k-move',
      type: 'move',
      isAiSuggestion: false,
      narrowerReadPageIds: [],
      page: { id: PAGE_ID, path: '/from' },
      toPath: '/to',
    },
  ])('stores a $type operation so that toDraftOperation reads it back', (op) => {
    expect(
      toDraftOperation({ ...emptyRow, ...toOperationRow(op) }),
    ).toStrictEqual(op);
  });
});
