import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { mockFn } from 'vitest-mock-extended';

import type { ISearchHistory } from '~/features/search/interfaces/search-history';

import type { DownshiftItem, GetItemProps } from '../interfaces/downshift';
import { SearchHistoryMenuItems } from './SearchHistoryMenuItems';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const buildHistory = (id: string, keyword: string): ISearchHistory => ({
  _id: id,
  keyword,
  lastSearchedAt: new Date('2026-01-01T00:00:00Z'),
});

type RegisteredItem = { index: number; item: DownshiftItem };

const renderMenu = (
  histories: readonly ISearchHistory[],
  options: { startIndex?: number; activeIndex?: number | null } = {},
): { registered: RegisteredItem[]; container: HTMLElement } => {
  const registered: RegisteredItem[] = [];
  const getItemProps = mockFn<GetItemProps>().mockImplementation((opts) => {
    if (opts?.item != null && opts.index != null) {
      registered.push({ index: opts.index, item: opts.item });
    }
    return {
      id: `item-${opts?.index}`,
      role: 'option',
      'aria-selected': false,
      className: opts?.className,
    };
  });

  const { container } = render(
    <SearchHistoryMenuItems
      histories={histories}
      startIndex={options.startIndex ?? 1}
      activeIndex={options.activeIndex ?? null}
      getItemProps={getItemProps}
    />,
  );
  return { registered, container };
};

describe('SearchHistoryMenuItems', () => {
  const histories = [
    buildHistory('h1', 'newest'),
    buildHistory('h2', 'middle'),
    buildHistory('h3', 'oldest'),
  ];

  it('renders the heading and the keywords in the given (newest first) order', () => {
    renderMenu(histories);

    expect(screen.getByText('search_history.title')).toBeTruthy();
    const rows = screen.getAllByRole('option');
    expect(rows).toHaveLength(3);
    ['newest', 'middle', 'oldest'].forEach((keyword, i) => {
      expect(within(rows[i]).getByText(keyword)).toBeTruthy();
    });
  });

  it('registers each row as a search item at consecutive indexes from startIndex', () => {
    const { registered } = renderMenu(histories, { startIndex: 3 });

    expect(registered).toEqual([
      { index: 3, item: { type: 'search', keyword: 'newest' } },
      { index: 4, item: { type: 'search', keyword: 'middle' } },
      { index: 5, item: { type: 'search', keyword: 'oldest' } },
    ]);
  });

  it('shows and registers the keyword in its stored form, quotes included', () => {
    const { registered } = renderMenu([buildHistory('h1', '"exact phrase"')]);

    expect(
      within(screen.getByRole('option')).getByText('"exact phrase"'),
    ).toBeTruthy();

    expect(registered[0].item).toEqual({
      type: 'search',
      keyword: '"exact phrase"',
    });
  });

  it('highlights only the row whose index equals activeIndex', () => {
    renderMenu(histories, { startIndex: 1, activeIndex: 2 });

    const active = screen
      .getAllByRole('option')
      .filter((o) => o.classList.contains('active'));
    expect(active).toHaveLength(1);
    expect(within(active[0]).getByText('middle')).toBeTruthy();
  });

  it('renders nothing for an empty list', () => {
    const { container, registered } = renderMenu([]);

    expect(container.innerHTML).toBe('');
    expect(registered).toEqual([]);
  });
});
