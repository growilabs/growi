import type React from 'react';
import type { IUserHasId } from '@growi/core';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createStore, Provider } from 'jotai';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import type { ISearchHistory } from '~/features/search/interfaces/search-history';
import { isSearchScopeChildrenAsDefaultAtom } from '~/states/server-configurations';

import {
  useSearchModalActions,
  useSearchModalStatus,
} from '../states/modal/search';

const mocks = vi.hoisted(() => ({
  postSearchHistory: vi.fn(),
  getSearchHistories: vi.fn(),
  routerPush: vi.fn(),
  routerPathname: { value: '/[[...path]]' },
  setSearchKeyword: vi.fn(),
  currentUser: { value: undefined as IUserHasId | undefined },
  apiv3Delete: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { keyword?: string }) =>
      opts?.keyword == null ? key : `${key}(${opts.keyword})`,
  }),
}));
vi.mock('~/client/util/apiv3-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/client/util/apiv3-client')>()),
  apiv3Delete: mocks.apiv3Delete,
}));
vi.mock('~/client/util/toastr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/client/util/toastr')>()),
  toastError: mocks.toastError,
}));
vi.mock('next/router', () => ({
  useRouter: () => ({
    push: mocks.routerPush,
    pathname: mocks.routerPathname.value,
  }),
}));
vi.mock('../services/search-history-api', () => ({
  postSearchHistory: mocks.postSearchHistory,
  getSearchHistories: mocks.getSearchHistories,
}));
vi.mock('~/states/global', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/states/global')>()),
  useCurrentUser: () => mocks.currentUser.value,
}));
vi.mock('~/states/page', () => ({
  useCurrentPagePath: () => '/foo/bar',
}));
vi.mock('~/states/search', () => ({
  useSetSearchKeyword: () => mocks.setSearchKeyword,
}));
vi.mock('~/stores/search', () => ({
  useSWRxSearch: () => ({
    isLoading: false,
    data: {
      data: [
        {
          data: {
            _id: 'page-id-1',
            path: '/page-result',
            creator: null,
            seenUsers: [],
          },
        },
      ],
    },
  }),
}));
vi.mock('@growi/ui/dist/components', () => ({
  PagePathLabel: ({ path }: { path: string }) => <span>{path}</span>,
  UserPicture: () => null,
}));

import SearchModal from './SearchModal';

type OpenArgs = {
  keywordOnInit?: string;
  onSearchOverride?: (keyword: string) => void;
  isSearchScopeChildrenAsDefault?: boolean;
  swrCache?: Map<unknown, unknown>;
};

const renderOpenedModal = ({
  keywordOnInit,
  onSearchOverride,
  isSearchScopeChildrenAsDefault = false,
  swrCache,
}: OpenArgs = {}) => {
  const store = createStore();
  store.set(isSearchScopeChildrenAsDefaultAtom, isSearchScopeChildrenAsDefault);
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <SWRConfig
      value={{
        provider: () => swrCache ?? new Map(),
        dedupingInterval: 0,
        shouldRetryOnError: false,
      }}
    >
      <Provider store={store}>{children}</Provider>
    </SWRConfig>
  );

  const { result } = renderHook(
    () => ({
      actions: useSearchModalActions(),
      status: useSearchModalStatus(),
    }),
    { wrapper },
  );
  act(() => result.current.actions.open(keywordOnInit, onSearchOverride));

  render(<SearchModal />, { wrapper });

  return {
    status: () => result.current.status,
    actions: () => result.current.actions,
  };
};

const recordedKeywords = (): unknown[] =>
  mocks.postSearchHistory.mock.calls.map(([keyword]) => keyword);

const buildHistory = (
  id: string,
  keyword: string,
  lastSearchedAt = '2026-01-01T00:00:00Z',
): ISearchHistory => ({
  _id: id,
  keyword,
  lastSearchedAt: new Date(lastSearchedAt),
});

const HISTORY_SECTION_TITLE = 'search_history.title';

const getOptions = (): HTMLElement[] => screen.getAllByRole('option');

// Let the history fetch settle (resolve, reject, or stay pending) before asserting absence
const flushHistoryFetch = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const activeOptionText = (): string | null =>
  getOptions().find((o) => o.classList.contains('active'))?.textContent ?? null;

const getInput = (): HTMLInputElement =>
  screen.getByPlaceholderText('Search...');

const typeKeyword = (keyword: string): void => {
  fireEvent.change(getInput(), { target: { value: keyword } });
};

const pressEnter = async (): Promise<void> => {
  await userEvent.type(getInput(), '{Enter}');
};

const getMenuItem = (text: string): HTMLElement => {
  const li = screen.getByText(text).closest('li');
  if (li == null) {
    throw new Error(`menu item not found: ${text}`);
  }
  return li;
};

// A page result renders its path split into parts, so find its row by the full-path title.
const getPageResultItem = (path: string): HTMLElement => {
  const li = screen.getByTitle(path).closest('li');
  if (li == null) {
    throw new Error(`page result not found: ${path}`);
  }
  return li;
};

describe('SearchModal search history recording', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser.value = mock<IUserHasId>({ _id: 'user-id' });
    mocks.routerPathname.value = '/[[...path]]';
    mocks.postSearchHistory.mockResolvedValue({
      _id: 'history-id',
      keyword: 'k',
      lastSearchedAt: new Date(),
    });
    mocks.routerPush.mockResolvedValue(true);
    mocks.getSearchHistories.mockResolvedValue([]);
  });

  describe('Enter', () => {
    it('records the trimmed input without the prefix: added by the children-scope default', async () => {
      const { status } = renderOpenedModal({
        isSearchScopeChildrenAsDefault: true,
      });

      typeKeyword('  hello world  ');
      expect(recordedKeywords()).toEqual([]);

      await pressEnter();

      expect(recordedKeywords()).toEqual(['hello world']);
      expect(mocks.setSearchKeyword).toHaveBeenCalledWith(
        expect.stringContaining('prefix:/foo/bar'),
      );
      expect(status().isOpened).toBe(false);
    });

    it('records the keyword when the modal was opened with a search override (from /_search)', async () => {
      mocks.routerPathname.value = '/_search';
      const onSearchOverride = vi.fn();
      renderOpenedModal({ onSearchOverride });

      typeKeyword('hello');
      await pressEnter();

      expect(recordedKeywords()).toEqual(['hello']);
      expect(onSearchOverride).toHaveBeenCalledWith('hello');
    });

    it('records a prefix: shown in the input on /_search as typed, since the user kept it', async () => {
      mocks.routerPathname.value = '/_search';
      const onSearchOverride = vi.fn();
      renderOpenedModal({
        keywordOnInit: 'prefix:/foo bar',
        onSearchOverride,
        isSearchScopeChildrenAsDefault: true,
      });
      expect(getInput().value).toBe('prefix:/foo bar');

      await pressEnter();

      expect(recordedKeywords()).toEqual(['prefix:/foo bar']);
      expect(onSearchOverride).toHaveBeenCalledWith('prefix:/foo bar');
    });

    it('does not record on /_private-legacy-pages, but still searches', async () => {
      mocks.routerPathname.value = '/_private-legacy-pages';
      const onSearchOverride = vi.fn();
      renderOpenedModal({ onSearchOverride });

      typeKeyword('hello');
      await pressEnter();

      expect(recordedKeywords()).toEqual([]);
      expect(onSearchOverride).toHaveBeenCalledWith('hello');
    });

    it('does not record on /_private-legacy-pages when opened without a search override (e.g. the / shortcut)', async () => {
      mocks.routerPathname.value = '/_private-legacy-pages';
      renderOpenedModal();

      typeKeyword('hello');
      await pressEnter();

      expect(recordedKeywords()).toEqual([]);
      expect(mocks.setSearchKeyword).toHaveBeenCalledWith('hello');
    });

    it('does not record for a guest, but still searches', async () => {
      mocks.currentUser.value = undefined;
      renderOpenedModal();

      typeKeyword('hello');
      await pressEnter();

      expect(recordedKeywords()).toEqual([]);
      expect(mocks.setSearchKeyword).toHaveBeenCalledWith('hello');
    });

    it('does not record a keyword longer than 200 characters, but still searches', async () => {
      const longKeyword = 'a'.repeat(201);
      renderOpenedModal();

      typeKeyword(longKeyword);
      await pressEnter();

      expect(recordedKeywords()).toEqual([]);
      expect(mocks.setSearchKeyword).toHaveBeenCalledWith(longKeyword);
    });

    it('searches and closes the modal without waiting for the record to complete', async () => {
      mocks.postSearchHistory.mockReturnValue(new Promise(() => {}));
      const { status } = renderOpenedModal();

      typeKeyword('hello');
      await pressEnter();

      expect(recordedKeywords()).toEqual(['hello']);
      expect(mocks.setSearchKeyword).toHaveBeenCalledWith('hello');
      expect(status().isOpened).toBe(false);
    });
  });

  describe('selecting a menu item', () => {
    it.each([
      {
        name: 'search in all',
        label: 'search_method_menu_item.search_in_all',
        url: '/_search?q=hello',
        recorded: 'hello',
      },
      {
        name: 'only children',
        label: 'search_method_menu_item.only_children_of_this_tree',
        url: `/_search?q=${encodeURIComponent('prefix:/foo/bar hello')}`,
        recorded: 'hello',
      },
      {
        name: 'exact match',
        label: 'search_method_menu_item.exact_mutch',
        url: `/_search?q=${encodeURIComponent('"hello"')}`,
        recorded: '"hello"',
      },
    ])('records the keyword of the $name method item and navigates to its URL', async ({
      label,
      url,
      recorded,
    }) => {
      const { status } = renderOpenedModal();

      typeKeyword('hello');
      fireEvent.click(getMenuItem(label));

      expect(recordedKeywords()).toEqual([recorded]);
      expect(mocks.routerPush).toHaveBeenCalledWith(url);
      await waitFor(() => expect(status().isOpened).toBe(false));
    });

    it('navigates to a page result without recording', async () => {
      const { status } = renderOpenedModal();

      typeKeyword('hello');
      fireEvent.click(getPageResultItem('/page-result'));

      expect(mocks.routerPush).toHaveBeenCalledWith('page-id-1');
      await waitFor(() => expect(status().isOpened).toBe(false));
      expect(recordedKeywords()).toEqual([]);
    });

    it('does not record the children method item for a blank input, but still navigates', () => {
      renderOpenedModal();

      typeKeyword('   ');
      fireEvent.click(
        within(screen.getByTestId('search-prefix-menu-item')).getByRole(
          'option',
        ),
      );

      expect(mocks.routerPush).toHaveBeenCalledWith(
        `/_search?q=${encodeURIComponent('prefix:/foo/bar    ')}`,
      );
      expect(recordedKeywords()).toEqual([]);
    });

    it('does not record a method item on /_private-legacy-pages', () => {
      mocks.routerPathname.value = '/_private-legacy-pages';
      renderOpenedModal();

      typeKeyword('hello');
      fireEvent.click(getMenuItem('search_method_menu_item.search_in_all'));

      expect(mocks.routerPush).toHaveBeenCalledWith('/_search?q=hello');
      expect(recordedKeywords()).toEqual([]);
    });

    it('does not record a method item for a guest', () => {
      mocks.currentUser.value = undefined;
      renderOpenedModal();

      typeKeyword('hello');
      fireEvent.click(getMenuItem('search_method_menu_item.search_in_all'));

      expect(mocks.routerPush).toHaveBeenCalledWith('/_search?q=hello');
      expect(recordedKeywords()).toEqual([]);
    });

    it('navigates without waiting for the record to complete', () => {
      mocks.postSearchHistory.mockReturnValue(new Promise(() => {}));
      renderOpenedModal();

      typeKeyword('hello');
      fireEvent.click(getMenuItem('search_method_menu_item.search_in_all'));

      expect(recordedKeywords()).toEqual(['hello']);
      expect(mocks.routerPush).toHaveBeenCalledWith('/_search?q=hello');
    });
  });

  describe('search history section', () => {
    it('shows up to 10 histories below the search method item for an empty input', async () => {
      mocks.getSearchHistories.mockResolvedValue(
        Array.from({ length: 11 }, (_, i) =>
          buildHistory(`h${i}`, `keyword-${i}`),
        ),
      );
      renderOpenedModal();

      await screen.findByText(HISTORY_SECTION_TITLE);

      const [methodItem, ...historyRows] = getOptions();
      expect(historyRows).toHaveLength(10);
      expect(
        within(methodItem).getByText(
          'search_method_menu_item.only_children_of_this_tree',
        ),
      ).toBeTruthy();
      historyRows.forEach((row, i) => {
        expect(within(row).getByText(`keyword-${i}`)).toBeTruthy();
      });
    });

    it('hides the histories once something is typed, leaving the existing items as before', async () => {
      mocks.getSearchHistories.mockResolvedValue([
        buildHistory('h1', 'previous'),
      ]);
      renderOpenedModal();
      await screen.findByText('previous');

      typeKeyword('hello');

      expect(screen.queryByText(HISTORY_SECTION_TITLE)).toBeNull();
      expect(screen.queryByText('previous')).toBeNull();
      expect(
        within(screen.getByTestId('search-all-menu-item')).getByRole('option'),
      ).toBeTruthy();
    });

    it.each([
      {
        name: 'the fetch fails',
        setup: () => {
          mocks.getSearchHistories.mockRejectedValue(new Error('failed'));
        },
      },
      {
        name: 'the fetch is still loading',
        setup: () => {
          mocks.getSearchHistories.mockReturnValue(new Promise(() => {}));
        },
      },
      {
        name: 'there are no histories',
        setup: () => {
          mocks.getSearchHistories.mockResolvedValue([]);
        },
      },
      {
        name: 'the user is a guest',
        setup: () => {
          mocks.currentUser.value = undefined;
          mocks.getSearchHistories.mockResolvedValue([
            buildHistory('h1', 'previous'),
          ]);
        },
      },
      {
        name: 'the modal is opened on /_private-legacy-pages',
        setup: () => {
          mocks.routerPathname.value = '/_private-legacy-pages';
          mocks.getSearchHistories.mockResolvedValue([
            buildHistory('h1', 'previous'),
          ]);
        },
      },
    ])('does not show the history section when $name', async ({ setup }) => {
      setup();
      renderOpenedModal();

      await flushHistoryFetch();

      expect(screen.queryByText(HISTORY_SECTION_TITLE)).toBeNull();
      expect(getOptions()).toHaveLength(1);
    });

    it('does not show a previously fetched list when the refetch on the next opening fails', async () => {
      const swrCache = new Map<unknown, unknown>();
      mocks.getSearchHistories.mockResolvedValueOnce([
        buildHistory('h1', 'previous'),
      ]);
      const { actions } = renderOpenedModal({ swrCache });
      await screen.findByText(HISTORY_SECTION_TITLE);

      act(() => actions().close());
      await waitFor(() => expect(screen.queryByRole('option')).toBeNull());

      mocks.getSearchHistories.mockRejectedValue(new Error('failed'));
      act(() => actions().open());
      await flushHistoryFetch();

      expect(mocks.getSearchHistories).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(HISTORY_SECTION_TITLE)).toBeNull();
      expect(screen.queryByText('previous')).toBeNull();
      expect(getOptions()).toHaveLength(1);
    });

    it.each([
      {
        name: 'the user is a guest',
        setup: () => {
          mocks.currentUser.value = undefined;
        },
      },
      {
        name: 'the modal is opened on /_private-legacy-pages',
        setup: () => {
          mocks.routerPathname.value = '/_private-legacy-pages';
        },
      },
    ])('does not request the histories when $name', async ({ setup }) => {
      setup();
      renderOpenedModal();

      await flushHistoryFetch();

      expect(mocks.getSearchHistories).not.toHaveBeenCalled();
    });

    it('keeps the search method item usable when the fetch fails', async () => {
      mocks.getSearchHistories.mockRejectedValue(new Error('failed'));
      renderOpenedModal();
      await flushHistoryFetch();

      fireEvent.click(
        within(screen.getByTestId('search-prefix-menu-item')).getByRole(
          'option',
        ),
      );

      expect(mocks.routerPush).toHaveBeenCalledWith(
        `/_search?q=${encodeURIComponent('prefix:/foo/bar ')}`,
      );
    });
  });

  describe('keyboard navigation with a typed keyword', () => {
    it('keeps the page results after the three search method items, without the history section', async () => {
      mocks.getSearchHistories.mockResolvedValue([
        buildHistory('h1', 'previous'),
      ]);
      renderOpenedModal();
      await screen.findByText('previous');

      typeKeyword('hello');
      await userEvent.type(
        getInput(),
        '{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}',
      );

      expect(screen.queryByText(HISTORY_SECTION_TITLE)).toBeNull();
      expect(mocks.routerPush).toHaveBeenCalledWith('page-id-1');
    });
  });

  describe('selecting a history', () => {
    beforeEach(() => {
      mocks.getSearchHistories.mockResolvedValue([
        buildHistory('h1', '"exact phrase"'),
        buildHistory('h2', 'other'),
      ]);
    });

    it('searches like Enter, scoped to the current page tree by the children-scope default, and records the stored keyword', async () => {
      const { status } = renderOpenedModal({
        isSearchScopeChildrenAsDefault: true,
      });

      await screen.findByText('"exact phrase"');
      fireEvent.click(getMenuItem('"exact phrase"'));

      expect(recordedKeywords()).toEqual(['"exact phrase"']);
      expect(mocks.setSearchKeyword).toHaveBeenCalledWith(
        'prefix:/foo/bar "exact phrase"',
      );
      expect(status().isOpened).toBe(false);
    });

    it('is selectable with the keyboard right after the search method item', async () => {
      const { status } = renderOpenedModal();
      await screen.findByText('"exact phrase"');

      await userEvent.type(getInput(), '{ArrowDown}{ArrowDown}{Enter}');

      expect(recordedKeywords()).toEqual(['"exact phrase"']);
      expect(mocks.setSearchKeyword).toHaveBeenCalledWith('"exact phrase"');
      expect(mocks.routerPush).not.toHaveBeenCalled();
      expect(status().isOpened).toBe(false);
    });

    it('hands the keyword to the search override when opened from /_search', async () => {
      mocks.routerPathname.value = '/_search';
      const onSearchOverride = vi.fn();
      const { status } = renderOpenedModal({ onSearchOverride });

      await screen.findByText('other');
      fireEvent.click(getMenuItem('other'));

      expect(recordedKeywords()).toEqual(['other']);
      expect(onSearchOverride).toHaveBeenCalledWith('other');
      expect(mocks.setSearchKeyword).not.toHaveBeenCalled();
      expect(status().isOpened).toBe(false);
    });
  });

  describe('deleting a history with its button', () => {
    const getDeleteButton = (keyword: string): HTMLElement =>
      screen.getByRole('button', {
        name: `search_history.delete_aria_label(${keyword})`,
      });

    const deleteButtonLabels = (): (string | null)[] =>
      screen
        .queryAllByRole('button', {
          name: /^search_history\.delete_aria_label/,
        })
        .map((button) => button.getAttribute('aria-label'));

    beforeEach(() => {
      mocks.apiv3Delete.mockResolvedValue({ data: {} });
    });

    it('deletes the history without searching, keeping the modal open', async () => {
      mocks.getSearchHistories.mockResolvedValue([
        buildHistory('h1', 'first'),
        buildHistory('h2', 'second'),
      ]);
      const { status } = renderOpenedModal();
      await screen.findByText('first');

      await userEvent.click(getDeleteButton('first'));

      expect(mocks.apiv3Delete).toHaveBeenCalledWith('/search-history/h1');
      expect(screen.queryByText('first')).toBeNull();
      expect(screen.getByText('second')).toBeTruthy();
      expect(mocks.setSearchKeyword).not.toHaveBeenCalled();
      expect(mocks.routerPush).not.toHaveBeenCalled();
      expect(recordedKeywords()).toEqual([]);
      expect(status().isOpened).toBe(true);
    });

    it('moves the highlight to the new last history when the highlighted last one is deleted', async () => {
      mocks.getSearchHistories.mockResolvedValue([
        buildHistory('h1', 'first'),
        buildHistory('h2', 'second'),
      ]);
      renderOpenedModal();
      await screen.findByText('second');
      await userEvent.type(getInput(), '{ArrowDown}{ArrowDown}{ArrowDown}');
      expect(activeOptionText()).toContain('second');

      await userEvent.click(getDeleteButton('second'));

      expect(activeOptionText()).toContain('first');
    });

    it('keeps the highlight on the same history when a history above it is deleted', async () => {
      mocks.getSearchHistories.mockResolvedValue([
        buildHistory('h1', 'first'),
        buildHistory('h2', 'second'),
        buildHistory('h3', 'third'),
        buildHistory('h4', 'fourth'),
      ]);
      renderOpenedModal();
      await screen.findByText('third');
      // The first ArrowDown highlights the method item, so three more reach 'third'
      await userEvent.type(getInput(), '{ArrowDown}'.repeat(4));
      expect(activeOptionText()).toContain('third');

      await userEvent.click(getDeleteButton('first'));

      expect(activeOptionText()).toContain('third');
    });

    it('keeps the highlight on the same row when an 11th history moves up into view', async () => {
      mocks.getSearchHistories.mockResolvedValue(
        Array.from({ length: 11 }, (_, i) =>
          buildHistory(`h${i}`, `keyword-${i}`),
        ),
      );
      renderOpenedModal();
      await screen.findByText('keyword-9');
      // The first ArrowDown highlights the method item, so the 10th history takes 11
      await userEvent.type(getInput(), '{ArrowDown}'.repeat(11));
      expect(activeOptionText()).toContain('keyword-9');

      await userEvent.click(getDeleteButton('keyword-9'));

      expect(screen.queryByText('keyword-9')).toBeNull();
      expect(activeOptionText()).toContain('keyword-10');
    });

    it('keeps the highlight on the search method item when the last history is deleted', async () => {
      mocks.getSearchHistories.mockResolvedValue([buildHistory('h1', 'only')]);
      renderOpenedModal();
      await screen.findByText('only');
      await userEvent.type(getInput(), '{ArrowDown}');
      expect(activeOptionText()).toContain(
        'search_method_menu_item.only_children_of_this_tree',
      );

      await userEvent.click(getDeleteButton('only'));

      expect(activeOptionText()).toContain(
        'search_method_menu_item.only_children_of_this_tree',
      );
    });

    it('puts the history back and reports the failure when the deletion fails', async () => {
      mocks.getSearchHistories.mockResolvedValue([
        buildHistory('h1', 'first', '2026-01-02T00:00:00Z'),
        buildHistory('h2', 'second'),
      ]);
      let failDelete: (reason: unknown) => void = () => {};
      mocks.apiv3Delete.mockReturnValue(
        new Promise((_resolve, reject) => {
          failDelete = reject;
        }),
      );
      const { status } = renderOpenedModal();
      await screen.findByText('first');

      await userEvent.click(getDeleteButton('first'));
      expect(screen.queryByText('first')).toBeNull();

      // apiv3 rejects with an array of errors
      await act(async () => failDelete([new Error('failed')]));

      await waitFor(() =>
        expect(deleteButtonLabels()).toEqual([
          'search_history.delete_aria_label(first)',
          'search_history.delete_aria_label(second)',
        ]),
      );
      expect(mocks.toastError).toHaveBeenCalledWith(
        'search_history.delete_failed',
      );
      expect(status().isOpened).toBe(true);
    });

    it('lets the Delete key delete no history the user did not highlight after a failed deletion puts one back', async () => {
      mocks.getSearchHistories.mockResolvedValue([
        buildHistory('h1', 'first', '2026-01-03T00:00:00Z'),
        buildHistory('h2', 'second', '2026-01-02T00:00:00Z'),
        buildHistory('h3', 'third'),
      ]);
      mocks.apiv3Delete.mockRejectedValueOnce([new Error('failed')]);
      renderOpenedModal();
      await screen.findByText('third');
      // The first ArrowDown highlights the method item, so three more reach 'third'
      await userEvent.type(getInput(), '{ArrowDown}'.repeat(4));

      await userEvent.click(getDeleteButton('first'));
      await waitFor(() =>
        expect(mocks.toastError).toHaveBeenCalledWith(
          'search_history.delete_failed',
        ),
      );
      await screen.findByText('first');
      await userEvent.type(getInput(), '{Delete}');

      expect(mocks.apiv3Delete).toHaveBeenLastCalledWith('/search-history/h3');
      expect(screen.getByText('second')).toBeTruthy();
    });

    it('removes the history section once the last history is deleted', async () => {
      mocks.getSearchHistories.mockResolvedValue([buildHistory('h1', 'only')]);
      const { status } = renderOpenedModal();
      await screen.findByText(HISTORY_SECTION_TITLE);

      await userEvent.click(getDeleteButton('only'));

      expect(screen.queryByText(HISTORY_SECTION_TITLE)).toBeNull();
      expect(getOptions()).toHaveLength(1);
      expect(status().isOpened).toBe(true);
    });
  });

  describe('when the list changes under the highlight', () => {
    const first = buildHistory('h1', 'first', '2026-01-03T00:00:00Z');
    const second = buildHistory('h2', 'second', '2026-01-02T00:00:00Z');
    const third = buildHistory('h3', 'third', '2026-01-01T00:00:00Z');

    type Deferred<T> = {
      promise: Promise<T>;
      resolve: (value: T) => void;
      reject: (reason: unknown) => void;
    };
    const deferred = <T,>(): Deferred<T> => {
      let resolve: (value: T) => void = () => {};
      let reject: (reason: unknown) => void = () => {};
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    // Deletes 'first' with its button, then reopens the modal before the DELETE
    // is answered; the refetch of the reopened modal stays pending until resolved
    const reopenWhileDeletingFirst = async () => {
      const pendingDelete = deferred<unknown>();
      const refetch = deferred<ISearchHistory[]>();
      mocks.getSearchHistories
        .mockResolvedValueOnce([first, second, third])
        .mockReturnValue(refetch.promise);
      mocks.apiv3Delete
        .mockReturnValueOnce(pendingDelete.promise)
        .mockResolvedValue({ data: {} });
      const { actions } = renderOpenedModal();
      await screen.findByText('third');
      await userEvent.click(
        screen.getByRole('button', {
          name: 'search_history.delete_aria_label(first)',
        }),
      );
      act(() => actions().close());
      await waitFor(() => expect(screen.queryByText('third')).toBeNull());
      act(() => actions().open());
      await screen.findByText('third');
      return { pendingDelete, refetch };
    };

    const pressDeleteKey = async (): Promise<void> => {
      await userEvent.type(getInput(), '{Delete}');
    };

    it('keeps the chosen history highlighted when a failed deletion puts another one back', async () => {
      const { pendingDelete } = await reopenWhileDeletingFirst();
      await userEvent.type(getInput(), '{ArrowDown}'.repeat(3));
      expect(activeOptionText()).toContain('third');

      await act(async () => pendingDelete.reject([new Error('failed')]));
      await screen.findByText('first');

      expect(activeOptionText()).toContain('third');
      await pressDeleteKey();
      expect(mocks.apiv3Delete).toHaveBeenLastCalledWith('/search-history/h3');
    });

    it('keeps the chosen history highlighted when a refetch brings a deleted one back', async () => {
      const { refetch } = await reopenWhileDeletingFirst();
      await userEvent.type(getInput(), '{ArrowDown}'.repeat(3));

      await act(async () => refetch.resolve([first, second, third]));
      await screen.findByText('first');

      expect(activeOptionText()).toContain('third');
      await pressDeleteKey();
      expect(mocks.apiv3Delete).toHaveBeenLastCalledWith('/search-history/h3');
    });

    it('keeps the chosen history highlighted when the successful deletion removes a refetched one again', async () => {
      const { pendingDelete, refetch } = await reopenWhileDeletingFirst();
      await act(async () => refetch.resolve([first, second, third]));
      await screen.findByText('first');
      await userEvent.type(getInput(), '{ArrowDown}'.repeat(3));
      expect(activeOptionText()).toContain('second');

      await act(async () => pendingDelete.resolve({ data: {} }));
      await waitFor(() => expect(screen.queryByText('first')).toBeNull());

      expect(activeOptionText()).toContain('second');
      await pressDeleteKey();
      expect(mocks.apiv3Delete).toHaveBeenLastCalledWith('/search-history/h2');
    });

    it('deletes the highlighted history after the failed deletion of the previously chosen one puts it back', async () => {
      const pendingDelete = deferred<unknown>();
      mocks.getSearchHistories.mockResolvedValue([first, second, third]);
      mocks.apiv3Delete
        .mockReturnValueOnce(pendingDelete.promise)
        .mockResolvedValue({ data: {} });
      renderOpenedModal();
      await screen.findByText('third');
      await userEvent.type(getInput(), '{ArrowDown}'.repeat(3));
      expect(activeOptionText()).toContain('second');
      await pressDeleteKey();
      expect(activeOptionText()).toContain('third');

      await act(async () => pendingDelete.reject([new Error('failed')]));
      await screen.findByText('second');

      expect(activeOptionText()).toContain('third');
      await pressDeleteKey();
      expect(mocks.apiv3Delete).toHaveBeenLastCalledWith('/search-history/h3');
    });

    it('highlights nothing when the chosen history itself disappears', async () => {
      const { pendingDelete, refetch } = await reopenWhileDeletingFirst();
      await act(async () => refetch.resolve([first, second, third]));
      await screen.findByText('first');
      await userEvent.type(getInput(), '{ArrowDown}'.repeat(2));
      expect(activeOptionText()).toContain('first');

      await act(async () => pendingDelete.resolve({ data: {} }));
      await waitFor(() => expect(screen.queryByText('first')).toBeNull());

      expect(activeOptionText()).toBeNull();
      await pressDeleteKey();
      expect(mocks.apiv3Delete).toHaveBeenCalledTimes(1);
    });
  });

  describe('deleting a history with the Delete key', () => {
    beforeEach(() => {
      mocks.apiv3Delete.mockResolvedValue({ data: {} });
      mocks.getSearchHistories.mockResolvedValue([
        buildHistory('h1', 'first'),
        buildHistory('h2', 'second'),
      ]);
    });

    it('deletes the highlighted history without typing into the input, searching, or closing the modal', async () => {
      const { status } = renderOpenedModal();
      await screen.findByText('first');
      // The first ArrowDown highlights the method item, the second the first history
      await userEvent.type(getInput(), '{ArrowDown}{ArrowDown}');
      expect(activeOptionText()).toContain('first');

      await userEvent.type(getInput(), '{Delete}');

      expect(mocks.apiv3Delete).toHaveBeenCalledWith('/search-history/h1');
      expect(screen.queryByText('first')).toBeNull();
      expect(screen.getByText('second')).toBeTruthy();
      expect(activeOptionText()).toContain('second');
      expect(mocks.setSearchKeyword).not.toHaveBeenCalled();
      expect(mocks.routerPush).not.toHaveBeenCalled();
      expect(recordedKeywords()).toEqual([]);
      expect(status().isOpened).toBe(true);
    });

    it('leaves a spaces-only input unchanged when deleting a history', async () => {
      renderOpenedModal();
      await screen.findByText('first');
      typeKeyword('  ');
      getInput().focus();
      getInput().setSelectionRange(0, 0);
      await userEvent.keyboard('{ArrowDown}{ArrowDown}');
      expect(activeOptionText()).toContain('first');

      await userEvent.keyboard('{Delete}');

      expect(mocks.apiv3Delete).toHaveBeenCalledWith('/search-history/h1');
      expect(getInput().value).toBe('  ');
    });

    it('deletes only one history and keeps a spaces-only input unchanged while the key is held down', async () => {
      renderOpenedModal();
      await screen.findByText('first');
      typeKeyword('  ');
      getInput().focus();
      getInput().setSelectionRange(0, 0);
      await userEvent.keyboard('{ArrowDown}{ArrowDown}');

      // fireEvent returns false when the event was default-prevented
      const results = [
        fireEvent.keyDown(getInput(), { key: 'Delete' }),
        fireEvent.keyDown(getInput(), { key: 'Delete', repeat: true }),
        fireEvent.keyDown(getInput(), { key: 'Delete', repeat: true }),
      ];

      expect(results).toEqual([false, false, false]);
      await waitFor(() =>
        expect(mocks.apiv3Delete).toHaveBeenCalledWith('/search-history/h1'),
      );
      expect(mocks.apiv3Delete).toHaveBeenCalledTimes(1);
      expect(getInput().value).toBe('  ');
    });

    it('deletes no history while the search method item is highlighted', async () => {
      renderOpenedModal();
      await screen.findByText('first');
      await userEvent.type(getInput(), '{ArrowDown}');
      expect(activeOptionText()).not.toContain('first');

      await userEvent.type(getInput(), '{Delete}');

      expect(mocks.apiv3Delete).not.toHaveBeenCalled();
      expect(screen.getByText('first')).toBeTruthy();
      expect(screen.getByText('second')).toBeTruthy();
    });

    it('still deletes a character in the input while a non-history item is highlighted', async () => {
      renderOpenedModal();
      await screen.findByText('first');
      typeKeyword('hello');

      await userEvent.type(getInput(), '{ArrowDown}{ArrowLeft}{Delete}');

      expect(getInput().value).toBe('hell');
      expect(mocks.apiv3Delete).not.toHaveBeenCalled();
    });
  });
});
