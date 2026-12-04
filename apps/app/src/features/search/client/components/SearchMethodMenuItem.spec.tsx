import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { mockFn } from 'vitest-mock-extended';

import type { DownshiftItem, GetItemProps } from '../interfaces/downshift';
import { SearchMethodMenuItem } from './SearchMethodMenuItem';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/states/page', () => ({
  useCurrentPagePath: () => '/foo/bar',
}));

const renderAndCollectItems = (searchKeyword: string): DownshiftItem[] => {
  const items: DownshiftItem[] = [];
  const getItemProps = mockFn<GetItemProps>().mockImplementation((options) => {
    if (options?.item != null) {
      items.push(options.item);
    }
    return { id: 'item', role: 'option', 'aria-selected': false };
  });

  render(
    <SearchMethodMenuItem
      activeIndex={null}
      searchKeyword={searchKeyword}
      getItemProps={getItemProps}
    />,
  );
  return items;
};

const toSearchedQuery = (item: DownshiftItem): string | null => {
  if (item.type !== 'navigate') {
    return null;
  }
  const url = new URL(item.url, 'http://localhost');
  return url.pathname === '/_search' ? url.searchParams.get('q') : null;
};

describe('SearchMethodMenuItem', () => {
  it('gives the three method items the query to search and the keyword to record', () => {
    const items = renderAndCollectItems('hello world');

    expect(items.map(toSearchedQuery)).toEqual([
      'hello world',
      'prefix:/foo/bar hello world',
      '"hello world"',
    ]);
    expect(items).toMatchObject([
      { type: 'navigate', historyKeyword: 'hello world' },
      { type: 'navigate', historyKeyword: 'hello world' },
      { type: 'navigate', historyKeyword: '"hello world"' },
    ]);
  });

  it.each([
    'C#',
    'a&b',
    'c++',
    '100%',
    'x=y',
  ])('searches %s as typed even when it contains URL-reserved characters', (keyword) => {
    const items = renderAndCollectItems(keyword);

    expect(items.map(toSearchedQuery)).toEqual([
      keyword,
      `prefix:/foo/bar ${keyword}`,
      `"${keyword}"`,
    ]);
  });

  it('searches the exact-match item with the same quoted keyword it records', () => {
    const [, , exact] = renderAndCollectItems('  hello world ');

    expect(exact).toMatchObject({ historyKeyword: '"hello world"' });
    expect(toSearchedQuery(exact)).toBe('"hello world"');
  });

  it('does not put the prefix: operator in the keyword to record for the children item', () => {
    const [, children] = renderAndCollectItems('hello');

    expect(children).toMatchObject({ historyKeyword: 'hello' });
    expect(toSearchedQuery(children)).toBe('prefix:/foo/bar hello');
  });

  it('renders only the children item for a blank input', () => {
    const items = renderAndCollectItems('');

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: 'navigate' });
    expect(toSearchedQuery(items[0])).toBe('prefix:/foo/bar ');
  });
});
