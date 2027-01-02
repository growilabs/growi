import { toCreatableOperationInputs } from './to-creatable-operation-inputs';

describe('toCreatableOperationInputs', () => {
  it('names the page by id and keeps its current path as the source of a move', () => {
    expect(
      toCreatableOperationInputs([
        {
          type: 'edit',
          page: { id: 'edited', path: '/edited' },
          baseRevisionId: 'rev',
          body: 'new body',
        },
        {
          type: 'move',
          page: { id: 'moved', path: '/from' },
          toPath: '/to',
        },
      ]),
    ).toEqual([
      {
        type: 'edit',
        pageId: 'edited',
        baseRevisionId: 'rev',
        body: 'new body',
      },
      { type: 'move', pageId: 'moved', fromPath: '/from', toPath: '/to' },
    ]);
  });
});
