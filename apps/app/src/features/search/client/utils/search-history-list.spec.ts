import type { ISearchHistory } from '~/features/search/interfaces/search-history';

import { removeHistory, restoreHistory } from './search-history-list';

const history = (_id: string): ISearchHistory => ({
  _id,
  keyword: _id,
  lastSearchedAt: new Date('2026-10-30T00:00:00.000Z'),
});

const ids = (list: ISearchHistory[] | undefined): string[] | undefined =>
  list?.map((h) => h._id);

describe('removeHistory', () => {
  it('removes the history and reports where it was', () => {
    const { histories, removed } = removeHistory(
      [history('a'), history('b'), history('c')],
      'b',
    );

    expect(ids(histories)).toEqual(['a', 'c']);
    expect(removed).toEqual({ history: history('b'), index: 1 });
  });

  it('reports nothing removed when the history is not in the list', () => {
    const list = [history('a')];

    expect(removeHistory(list, 'b')).toEqual({
      histories: list,
      removed: null,
    });
  });

  it('reports nothing removed when the list is not fetched', () => {
    expect(removeHistory(undefined, 'a')).toEqual({
      histories: undefined,
      removed: null,
    });
  });
});

describe('restoreHistory', () => {
  it('puts the history back at the position it was removed from', () => {
    expect(
      ids(
        restoreHistory([history('a'), history('c')], {
          history: history('b'),
          index: 1,
        }),
      ),
    ).toEqual(['a', 'b', 'c']);
  });

  it('puts the history at the end when the list has become shorter than its position', () => {
    expect(
      ids(restoreHistory([history('a')], { history: history('c'), index: 2 })),
    ).toEqual(['a', 'c']);
  });

  it('does not duplicate a history that is already back in the list', () => {
    const list = [history('b'), history('a')];

    expect(restoreHistory(list, { history: history('b'), index: 1 })).toEqual(
      list,
    );
  });

  it('leaves a list that is not fetched as it is', () => {
    expect(
      restoreHistory(undefined, { history: history('a'), index: 0 }),
    ).toBeUndefined();
  });
});
