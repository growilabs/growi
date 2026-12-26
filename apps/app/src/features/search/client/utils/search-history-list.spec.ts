import type { ISearchHistory } from '~/features/search/interfaces/search-history';

import { removeHistory, restoreHistory } from './search-history-list';

const history = (_id: string, lastSearchedAt: string): ISearchHistory => ({
  _id,
  keyword: _id,
  lastSearchedAt: new Date(lastSearchedAt),
});

// Newest first, as the server lists them
const a = history('a', '2026-10-30T03:00:00.000Z');
const b = history('b', '2026-10-30T02:00:00.000Z');
const c = history('c', '2026-10-30T01:00:00.000Z');

const ids = (list: ISearchHistory[] | undefined): string[] | undefined =>
  list?.map((h) => h._id);

describe('removeHistory', () => {
  it('removes the history and returns it', () => {
    const { histories, removed } = removeHistory([a, b, c], 'b');

    expect(ids(histories)).toEqual(['a', 'c']);
    expect(removed).toEqual(b);
  });

  it('returns nothing removed when the history is not in the list', () => {
    const list = [a];

    expect(removeHistory(list, 'b')).toEqual({
      histories: list,
      removed: null,
    });
  });

  it('returns nothing removed when the list is not fetched', () => {
    expect(removeHistory(undefined, 'a')).toEqual({
      histories: undefined,
      removed: null,
    });
  });
});

describe('restoreHistory', () => {
  it.each([
    {
      name: 'at the top',
      list: [b, c],
      restored: a,
      expected: ['a', 'b', 'c'],
    },
    {
      name: 'in the middle',
      list: [a, c],
      restored: b,
      expected: ['a', 'b', 'c'],
    },
    {
      name: 'at the end',
      list: [a, b],
      restored: c,
      expected: ['a', 'b', 'c'],
    },
    { name: 'into an empty list', list: [], restored: b, expected: ['b'] },
  ])('puts the history back by its last search time $name', ({
    list,
    restored,
    expected,
  }) => {
    expect(ids(restoreHistory(list, restored))).toEqual(expected);
  });

  it('puts the history below a history recorded after it was removed', () => {
    const recorded = history('d', '2026-10-30T04:00:00.000Z');

    expect(ids(restoreHistory([recorded, a, c], b))).toEqual([
      'd',
      'a',
      'b',
      'c',
    ]);
  });

  it('orders histories searched at the same time by id, larger first', () => {
    const sameTime = '2026-10-30T02:00:00.000Z';

    expect(
      ids(
        restoreHistory(
          [history('y', sameTime), history('w', sameTime)],
          history('x', sameTime),
        ),
      ),
    ).toEqual(['y', 'x', 'w']);
  });

  it('does not duplicate a history that is already back in the list', () => {
    const list = [b, a];

    expect(restoreHistory(list, b)).toEqual(list);
  });

  it('leaves a list that is not fetched as it is', () => {
    expect(restoreHistory(undefined, a)).toBeUndefined();
  });
});
