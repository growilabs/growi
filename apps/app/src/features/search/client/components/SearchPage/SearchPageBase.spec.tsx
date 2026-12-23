import type { JSX } from 'react';
import React, { createRef } from 'react';
import type { IPageHasId } from '@growi/core';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { atom } from 'jotai';
import type { SWRInfiniteResponse } from 'swr/infinite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { ISelectableAll } from '~/client/interfaces/selectable-all';
import type {
  IFormattedSearchResult,
  IPageWithSearchMeta,
} from '~/interfaces/search';

// --- Mock the heavy / environment-coupled dependencies of SearchPageBase ---
// Search service atoms must resolve truthy, otherwise the component early-returns
// the "not configured" placeholder and never mounts the selection layer.
vi.mock('~/states/server-configurations', () => ({
  isSearchServiceConfiguredAtom: atom(true),
  isSearchServiceReachableAtom: atom(true),
}));

vi.mock('~/states/search', () => ({
  useKeywordManager: vi.fn(),
}));

vi.mock('~/states/context', () => ({
  useIsGuestUser: vi.fn(() => false),
  useIsReadOnlyUser: vi.fn(() => false),
}));

// Capture the delete modal `open` action so the bulk-deletion hook can be
// asserted to receive ONLY the selected subset of the accumulated page list.
const deleteModalSpy = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('~/states/ui/modal/page-delete', () => ({
  usePageDeleteModalActions: vi.fn(() => ({ open: deleteModalSpy.open })),
}));

// Passthrough stub for the infinite-scroll wrapper: renders the wrapped list
// (children) plus the endingIndicator so the error/retry control is observable,
// and records its props so `isReachingEnd` wiring can be asserted.
const infiniteScrollSpy = vi.hoisted(() => ({
  lastProps: undefined as
    | {
        isReachingEnd?: boolean;
        children?: React.ReactNode;
        endingIndicator?: React.ReactNode;
      }
    | undefined,
}));
vi.mock('~/client/components/InfiniteScroll', () => ({
  default: (props: {
    isReachingEnd?: boolean;
    children?: React.ReactNode;
    endingIndicator?: React.ReactNode;
  }) => {
    infiniteScrollSpy.lastProps = props;
    return (
      <div data-testid="infinite-scroll">
        {props.children}
        {props.endingIndicator}
      </div>
    );
  },
}));

vi.mock('~/stores/page-listing', () => ({
  mutatePageTree: vi.fn(),
  mutateRecentlyUpdated: vi.fn(),
}));

vi.mock('~/client/util/toastr', () => ({
  toastSuccess: vi.fn(),
}));

vi.mock('next-i18next', () => ({
  useTranslation: vi.fn(() => ({ t: (key: string) => key })),
}));

vi.mock('@growi/ui/dist/components', () => ({
  LoadingSpinner: () => null,
}));

// SearchResultContent is the only dynamic import of SearchPageBase; record its
// props so the preview body slot wiring can be observed.
const previewSpy = vi.hoisted(() => ({
  lastProps: undefined as
    | {
        pageWithMeta: IPageWithSearchMeta;
        renderBody?: (body: React.ReactNode) => React.ReactNode;
      }
    | undefined,
}));
vi.mock('next/dynamic', () => ({
  default: () => {
    return function MockDynamic(props: {
      pageWithMeta: IPageWithSearchMeta;
      renderBody?: (body: React.ReactNode) => React.ReactNode;
    }) {
      previewSpy.lastProps = props;
      return (
        <div data-testid="preview">
          {props.renderBody != null
            ? props.renderBody(<span data-testid="preview-body" />)
            : null}
        </div>
      );
    };
  },
}));

// Capture the props SearchPageBase hands to SearchResultList so the right-pane
// preview selection (`selectedPageId`) can be observed, and the user's preview
// choice can be simulated by invoking the captured `onPageSelected`.
const searchResultListSpy = vi.hoisted(() => ({
  lastProps: undefined as
    | {
        selectedPageId?: string;
        pages: IPageWithSearchMeta[];
        scrollElement: HTMLElement | null;
        selectedPageIds?: ReadonlySet<string>;
        listSize?: number;
        onPageSelected?: (page?: IPageWithSearchMeta) => void;
        onCheckboxChanged?: (isChecked: boolean, pageId: string) => void;
        onPreviewedPageDeleted?: () => void;
      }
    | undefined,
}));

// Decouple from the real list: only the imperative selectAll/deselectAll surface
// and the selection props are relevant to SearchPageBase, so provide a
// ref-forwarding stub that records its props and renders nothing.
vi.mock('./SearchResultList', () => ({
  SearchResultList: React.forwardRef<
    ISelectableAll,
    {
      selectedPageId?: string;
      pages: IPageWithSearchMeta[];
      scrollElement: HTMLElement | null;
      selectedPageIds?: ReadonlySet<string>;
      listSize?: number;
      onPageSelected?: (page?: IPageWithSearchMeta) => void;
      onCheckboxChanged?: (isChecked: boolean, pageId: string) => void;
      onPreviewedPageDeleted?: () => void;
    }
  >((props, ref) => {
    searchResultListSpy.lastProps = props;
    React.useImperativeHandle(ref, () => ({
      selectAll: vi.fn(),
      deselectAll: vi.fn(),
    }));
    return null;
  }),
}));

import type {
  IResettableAfterMutation,
  IReturnSelectedPageIds,
} from './SearchPageBase';
import {
  SearchPageBase,
  usePageDeleteModalForBulkDeletion,
} from './SearchPageBase';

type SelectableRef = ISelectableAll &
  IReturnSelectedPageIds &
  IResettableAfterMutation;

const createPage = (id: string): IPageWithSearchMeta =>
  mock<IPageWithSearchMeta>({
    data: mock<IPageHasId>({ _id: id, path: `/page/${id}` }),
  });

const noopControls = {
  searchControl: null,
  searchResultListHead: (<span />) as JSX.Element,
  searchPager: null,
};

describe('SearchPageBase selection reset (resetKey-driven)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('preserves selection when pages are appended under the same resetKey', () => {
    const ref = createRef<SelectableRef>();
    const initialPages = [createPage('a'), createPage('b')];

    const { rerender } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={initialPages}
        {...noopControls}
      />,
    );

    // select everything currently loaded
    act(() => {
      ref.current?.selectAll();
    });
    expect(ref.current?.getSelectedPageIds?.().size).toBe(2);

    // append more pages (infinite scroll) with the SAME resetKey
    const appendedPages = [...initialPages, createPage('c'), createPage('d')];
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={appendedPages}
        {...noopControls}
      />,
    );

    // previously selected items remain selected (not cleared by the append)
    const selected = ref.current?.getSelectedPageIds?.();
    expect(selected?.size).toBe(2);
    expect(selected?.has('a')).toBe(true);
    expect(selected?.has('b')).toBe(true);
  });

  it('clears selection and notifies count 0 when resetKey changes', () => {
    const ref = createRef<SelectableRef>();
    const onChanged = vi.fn();
    const pages = [createPage('a'), createPage('b')];

    const { rerender } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={pages}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );

    act(() => {
      ref.current?.selectAll();
    });
    expect(ref.current?.getSelectedPageIds?.().size).toBe(2);

    onChanged.mockClear();

    // new search / condition change => resetKey changes
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-2"
        pages={pages}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );

    expect(ref.current?.getSelectedPageIds?.().size).toBe(0);
    expect(onChanged).toHaveBeenLastCalledWith(0, 0);
  });

  it('selectAll selects every accumulated page across appends', () => {
    const ref = createRef<SelectableRef>();

    const { rerender } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={[createPage('a'), createPage('b')]}
        {...noopControls}
      />,
    );

    // accumulate more pages under the same resetKey before selecting
    const accumulated = [createPage('a'), createPage('b'), createPage('c')];
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={accumulated}
        {...noopControls}
      />,
    );

    act(() => {
      ref.current?.selectAll();
    });

    const selected = ref.current?.getSelectedPageIds?.();
    expect(selected?.size).toBe(3);
    expect(selected?.has('a')).toBe(true);
    expect(selected?.has('b')).toBe(true);
    expect(selected?.has('c')).toBe(true);
  });
});

describe('SearchPageBase right-pane preview initial selection (2-stage, resetKey-driven)', () => {
  beforeEach(() => {
    searchResultListSpy.lastProps = undefined;
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('selects the first item as preview on the first data arrival for a new search', () => {
    const ref = createRef<SelectableRef>();

    render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={[createPage('a'), createPage('b')]}
        {...noopControls}
      />,
    );

    expect(searchResultListSpy.lastProps?.selectedPageId).toBe('a');
  });

  it('keeps the user-selected preview when pages are appended under the same resetKey', () => {
    const ref = createRef<SelectableRef>();
    const initialPages = [createPage('a'), createPage('b')];

    const { rerender } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={initialPages}
        {...noopControls}
      />,
    );

    // the first item is the initial preview
    expect(searchResultListSpy.lastProps?.selectedPageId).toBe('a');

    // user picks a non-first item as the preview
    act(() => {
      searchResultListSpy.lastProps?.onPageSelected?.(initialPages[1]);
    });
    expect(searchResultListSpy.lastProps?.selectedPageId).toBe('b');

    // append more pages (infinite scroll) with the SAME resetKey
    const appendedPages = [...initialPages, createPage('c'), createPage('d')];
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={appendedPages}
        {...noopControls}
      />,
    );

    // the user's chosen preview is preserved, not reset to the first item
    expect(searchResultListSpy.lastProps?.selectedPageId).toBe('b');
  });

  it('resets the preview to the new first item when the resetKey changes', () => {
    const ref = createRef<SelectableRef>();
    const firstSearchPages = [createPage('a'), createPage('b')];

    const { rerender } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={firstSearchPages}
        {...noopControls}
      />,
    );

    // user picks a non-first item as the preview under the first search
    act(() => {
      searchResultListSpy.lastProps?.onPageSelected?.(firstSearchPages[1]);
    });
    expect(searchResultListSpy.lastProps?.selectedPageId).toBe('b');

    // new search / condition change => resetKey changes; new data has not arrived yet
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-2"
        pages={[]}
        {...noopControls}
      />,
    );

    // first data arrival for the new resetKey => first item of the new results
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-2"
        pages={[createPage('x'), createPage('y')]}
        {...noopControls}
      />,
    );

    expect(searchResultListSpy.lastProps?.selectedPageId).toBe('x');
  });

  it('selects the first item again when the resetKey returns to an earlier search after an empty one', () => {
    const ref = createRef<SelectableRef>();
    const firstPages = [createPage('a'), createPage('b')];

    const { rerender, queryByTestId } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={firstPages}
        {...noopControls}
      />,
    );
    expect(searchResultListSpy.lastProps?.selectedPageId).toBe('a');

    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-2"
        pages={[]}
        {...noopControls}
      />,
    );
    expect(queryByTestId('preview')).not.toBeInTheDocument();

    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={[createPage('a'), createPage('b')]}
        {...noopControls}
      />,
    );

    expect(searchResultListSpy.lastProps?.selectedPageId).toBe('a');
    expect(queryByTestId('preview')).toBeInTheDocument();
  });

  // A-2: with `keepPreviousData: true` (legacy number-pager path), `pages` can
  // still hold the PREVIOUS page's stale data for one commit after `resetKey`
  // changes, before the real refetch for the new resetKey lands. Naively
  // re-applying `pages[0]` on that stale commit pinned the preview to the old
  // page's first article forever (the later, genuinely-new arrival was then
  // ignored as "already applied").
  it('does not pin the preview to stale pages served under the OLD resetKey (A-2, keepPreviousData)', () => {
    const ref = createRef<SelectableRef>();
    const staleFirstSearchPages = [createPage('old-a'), createPage('old-b')];

    const { rerender } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={staleFirstSearchPages}
        {...noopControls}
      />,
    );
    expect(searchResultListSpy.lastProps?.selectedPageId).toBe('old-a');

    // resetKey changes (e.g. pager navigation), but `keepPreviousData` means
    // `pages` is STILL the same stale reference for this commit.
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-2"
        pages={staleFirstSearchPages}
        {...noopControls}
      />,
    );
    // the preview must not be re-pinned to the stale page's first item
    expect(searchResultListSpy.lastProps?.selectedPageId).toBeUndefined();

    // the real refetch for resetKey "search-2" lands: a genuinely NEW array.
    const newSearchPages = [createPage('new-x'), createPage('new-y')];
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-2"
        pages={newSearchPages}
        {...noopControls}
      />,
    );

    expect(searchResultListSpy.lastProps?.selectedPageId).toBe('new-x');
  });
});

describe('SearchPageBase resetAfterMutation (A-3/A-7)', () => {
  beforeEach(() => {
    searchResultListSpy.lastProps = undefined;
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('clears the preview and selection without changing resetKey', () => {
    const ref = createRef<SelectableRef>();
    const onChanged = vi.fn();
    const pages = [createPage('a'), createPage('b')];

    render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={pages}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );

    // user picks a non-first preview and selects a row
    act(() => {
      searchResultListSpy.lastProps?.onPageSelected?.(pages[1]);
      ref.current?.selectAll();
    });
    expect(searchResultListSpy.lastProps?.selectedPageId).toBe('b');
    expect(ref.current?.getSelectedPageIds?.().size).toBe(2);

    onChanged.mockClear();

    // same-search mutation (e.g. bulk delete completion) — resetKey is UNCHANGED
    act(() => {
      ref.current?.resetAfterMutation();
    });

    expect(searchResultListSpy.lastProps?.selectedPageId).toBeUndefined();
    expect(ref.current?.getSelectedPageIds?.().size).toBe(0);
    expect(onChanged).toHaveBeenCalledWith(0, 0);
  });

  // `setSize(1)` (called by the caller just before resetAfterMutation) makes
  // useSWRInfinite synchronously return the STALE, not-yet-revalidated first
  // chunk (revalidateFirstPage: false), so a naive "re-arm auto-selection of
  // pages[0]" implementation would either (a) briefly re-select the very page
  // that was just deleted, or (b) mark that stale arrival as "applied" and
  // then permanently ignore the real, revalidated data that lands right after
  // — leaving the preview stuck on stale/deleted content indefinitely. Since
  // no requirement demands auto-picking a new preview after a mutation (Req
  // 6.1 only covers a NEW search), resetAfterMutation must leave the preview
  // cleared rather than opportunistically re-adopting the next arrival.
  it('does not re-adopt a later pages arrival under the same resetKey as the new preview (avoids the stale-chunk race)', () => {
    const ref = createRef<SelectableRef>();
    const pages = [createPage('a'), createPage('b')];

    const { rerender } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={pages}
        {...noopControls}
      />,
    );
    expect(searchResultListSpy.lastProps?.selectedPageId).toBe('a');

    act(() => {
      ref.current?.resetAfterMutation();
    });
    expect(searchResultListSpy.lastProps?.selectedPageId).toBeUndefined();

    // the post-mutation refetch lands under the SAME resetKey with a smaller,
    // genuinely NEW pages array (the deleted page is gone).
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={[createPage('b')]}
        {...noopControls}
      />,
    );

    // preview stays cleared — the user can click a row to preview again.
    expect(searchResultListSpy.lastProps?.selectedPageId).toBeUndefined();
  });
});

describe('SearchPageBase select-all header follows appended pages (append re-notify)', () => {
  beforeEach(() => {
    searchResultListSpy.lastProps = undefined;
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('re-notifies partial selection (indeterminate) when unselected pages are appended under the same resetKey', () => {
    const ref = createRef<SelectableRef>();
    const onChanged = vi.fn();
    const initialPages = [createPage('a'), createPage('b')];

    const { rerender } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={initialPages}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );

    // select every currently-loaded item => parent renders "checked"
    act(() => {
      ref.current?.selectAll();
    });

    onChanged.mockClear();

    // append more (unselected) pages via infinite scroll under the SAME resetKey
    const appendedPages = [...initialPages, createPage('c'), createPage('d')];
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={appendedPages}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );

    // parent is re-notified with the CURRENT selected count vs the CURRENT
    // accumulated total => selectedCount(2) < totalCount(4) => indeterminate (Req 4.5)
    expect(onChanged).toHaveBeenLastCalledWith(2, 4);
  });

  it('re-notifies full selection (checked) once the appended pages are also selected (Req 4.6)', () => {
    const ref = createRef<SelectableRef>();
    const onChanged = vi.fn();
    const initialPages = [createPage('a'), createPage('b')];

    const { rerender } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={initialPages}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );

    // select the two visible pages
    act(() => {
      searchResultListSpy.lastProps?.onCheckboxChanged?.(true, 'a');
      searchResultListSpy.lastProps?.onCheckboxChanged?.(true, 'b');
    });

    // append two more (unselected) pages under the SAME resetKey => the
    // append-follow effect reports indeterminate (2 of 4 selected)
    const appendedPages = [...initialPages, createPage('c'), createPage('d')];
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={appendedPages}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );
    expect(onChanged).toHaveBeenLastCalledWith(2, 4);

    onChanged.mockClear();

    // now the user selects the newly-loaded rows too (reachable only after the
    // append) => selectedCount(4) === totalCount(4) => checked (Req 4.6)
    act(() => {
      searchResultListSpy.lastProps?.onCheckboxChanged?.(true, 'c');
      searchResultListSpy.lastProps?.onCheckboxChanged?.(true, 'd');
    });

    expect(onChanged).toHaveBeenLastCalledWith(4, 4);
  });

  it('does not double-fire the append re-notify on a resetKey change (still notifies count 0)', () => {
    const ref = createRef<SelectableRef>();
    const onChanged = vi.fn();
    const pages = [createPage('a'), createPage('b')];

    const { rerender } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={pages}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );

    act(() => {
      ref.current?.selectAll();
    });

    onChanged.mockClear();

    // new search / condition change => resetKey changes AND pages reference changes
    const newPages = [createPage('x'), createPage('y')];
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-2"
        pages={newPages}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );

    // the selection-clear effect owns the notification on a resetKey change;
    // the append re-notify must not fight it
    expect(onChanged).toHaveBeenLastCalledWith(0, 0);
  });
});

describe('SearchPageBase drops selections of rows removed from the list (Req 11.6)', () => {
  beforeEach(() => {
    searchResultListSpy.lastProps = undefined;
    vi.clearAllMocks();
  });

  it('stops counting a selected row once it is deleted from the list', () => {
    const ref = createRef<SelectableRef>();
    const onChanged = vi.fn();
    const pages = [createPage('a'), createPage('b'), createPage('c')];

    const { rerender } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={pages}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );

    act(() => {
      ref.current?.selectAll();
    });

    // a row deleted from its menu leaves the list under the same search
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={[pages[0], pages[2]]}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );

    // the remaining rows are still all selected => header stays checked
    expect(onChanged).toHaveBeenLastCalledWith(2, 2);
    expect([...(ref.current?.getSelectedPageIds?.() ?? [])]).toEqual([
      'a',
      'c',
    ]);
  });

  it('drops every removed row at once (a recursive delete also removes descendants)', () => {
    const ref = createRef<SelectableRef>();
    const onChanged = vi.fn();
    const pages = [
      createPage('parent'),
      createPage('child'),
      createPage('other'),
    ];

    const { rerender } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={pages}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );

    act(() => {
      searchResultListSpy.lastProps?.onCheckboxChanged?.(true, 'parent');
      searchResultListSpy.lastProps?.onCheckboxChanged?.(true, 'child');
    });

    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={[pages[2]]}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );

    expect(onChanged).toHaveBeenLastCalledWith(0, 1);
    expect(ref.current?.getSelectedPageIds?.().size).toBe(0);
  });
});

const createInfiniteScrollProps = (overrides?: {
  hasLoadedAll?: boolean;
  hasError?: boolean;
  onRetry?: () => void;
}) => ({
  swrInfiniteResponse:
    mock<SWRInfiniteResponse<IFormattedSearchResult, Error>>(),
  hasLoadedAll: false,
  hasError: false,
  onRetry: vi.fn(),
  ...overrides,
});

describe('SearchPageBase infinite-scroll rendering slot', () => {
  beforeEach(() => {
    infiniteScrollSpy.lastProps = undefined;
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const pagerControls = {
    searchControl: null,
    searchResultListHead: (<span />) as JSX.Element,
    searchPager: (<div data-testid="search-pager" />) as JSX.Element,
  };

  it('wraps the list in InfiniteScroll and hides the numbered pager when infiniteScroll is provided', () => {
    const infiniteScroll = createInfiniteScrollProps();

    const { queryByTestId } = render(
      <SearchPageBase
        resetKey="search-1"
        pages={[createPage('a'), createPage('b')]}
        infiniteScroll={infiniteScroll}
        {...pagerControls}
      />,
    );

    // sentinel/infinite-scroll wrapper is rendered ...
    expect(queryByTestId('infinite-scroll')).not.toBeNull();
    // ... while the legacy numbered pager is NOT rendered
    expect(queryByTestId('search-pager')).toBeNull();
  });

  it.each([
    { hasLoadedAll: false, hasError: false, stopsSentinel: false },
    { hasLoadedAll: true, hasError: false, stopsSentinel: true },
    // Stopping on an error prevents a tight setSize retry loop (Req 1.6).
    { hasLoadedAll: false, hasError: true, stopsSentinel: true },
  ])('stops the sentinel ($stopsSentinel) when hasLoadedAll=$hasLoadedAll and hasError=$hasError', ({
    hasLoadedAll,
    hasError,
    stopsSentinel,
  }) => {
    render(
      <SearchPageBase
        resetKey="search-1"
        pages={[createPage('a'), createPage('b')]}
        infiniteScroll={createInfiniteScrollProps({ hasLoadedAll, hasError })}
        {...pagerControls}
      />,
    );

    expect(infiniteScrollSpy.lastProps?.isReachingEnd).toBe(stopsSentinel);
  });

  it('renders the numbered pager and no InfiniteScroll when infiniteScroll is not provided (legacy)', () => {
    const { queryByTestId } = render(
      <SearchPageBase
        resetKey="search-1"
        pages={[createPage('a'), createPage('b')]}
        {...pagerControls}
      />,
    );

    expect(queryByTestId('search-pager')).not.toBeNull();
    expect(queryByTestId('infinite-scroll')).toBeNull();
  });

  it('renders a retry control in the endingIndicator on error and invokes onRetry when clicked', () => {
    const onRetry = vi.fn();
    const infiniteScroll = createInfiniteScrollProps({
      hasError: true,
      onRetry,
    });

    const { getByRole } = render(
      <SearchPageBase
        resetKey="search-1"
        pages={[createPage('a'), createPage('b')]}
        infiniteScroll={infiniteScroll}
        {...pagerControls}
      />,
    );

    const retryButton = getByRole('button', { name: 'Retry' });
    fireEvent.click(retryButton);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('renders no retry control in the endingIndicator when there is no error', () => {
    const infiniteScroll = createInfiniteScrollProps({
      hasLoadedAll: true,
      hasError: false,
    });

    const { queryByRole } = render(
      <SearchPageBase
        resetKey="search-1"
        pages={[createPage('a'), createPage('b')]}
        infiniteScroll={infiniteScroll}
        {...pagerControls}
      />,
    );

    expect(queryByRole('button', { name: 'Retry' })).toBeNull();
  });
});

// #190441: SearchResultList renders only the rows around the viewport and
// memoizes each row, so SearchPageBase must hand it stable handlers, the live
// selection Set and the row count for `aria-setsize`.
describe('SearchPageBase wiring for the virtualized result list', () => {
  const createPages = (count: number): IPageWithSearchMeta[] =>
    Array.from({ length: count }, (_, i) => createPage(`p${i}`));

  beforeEach(() => {
    searchResultListSpy.lastProps = undefined;
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('hands the scroll container to the list once mounted', () => {
    render(
      <SearchPageBase
        resetKey="search-1"
        pages={createPages(2)}
        {...noopControls}
      />,
    );

    const scrollElement = searchResultListSpy.lastProps?.scrollElement;
    expect(scrollElement).toBeInstanceOf(HTMLElement);
    expect(scrollElement?.classList.contains('overflow-y-scroll')).toBe(true);
  });

  it('passes the current selection to the list across preview switches, checkbox changes and appends', () => {
    const ref = createRef<SelectableRef>();
    const pages = createPages(3);

    const { rerender } = render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={pages}
        {...noopControls}
      />,
    );

    act(() => {
      searchResultListSpy.lastProps?.onPageSelected?.(pages[1]);
    });
    act(() => {
      searchResultListSpy.lastProps?.onCheckboxChanged?.(true, 'p2');
    });
    rerender(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={[...pages, createPage('p3')]}
        {...noopControls}
      />,
    );

    // Rows remounted after the append take their checkbox state from this.
    expect([...(searchResultListSpy.lastProps?.selectedPageIds ?? [])]).toEqual(
      ['p2'],
    );
    expect([...(ref.current?.getSelectedPageIds?.() ?? [])]).toEqual(['p2']);
  });

  it('still clears the preview through the stable onPreviewedPageDeleted handler', () => {
    const pages = createPages(2);

    render(
      <SearchPageBase resetKey="search-1" pages={pages} {...noopControls} />,
    );
    expect(searchResultListSpy.lastProps?.selectedPageId).toBe('p0');

    act(() => {
      searchResultListSpy.lastProps?.onPreviewedPageDeleted?.();
    });

    expect(searchResultListSpy.lastProps?.selectedPageId).toBeUndefined();
  });

  it('counts and bulk-deletes selections of rows the list does not render (Req 9.3)', () => {
    const ref = createRef<SelectableRef>();
    const onChanged = vi.fn();
    const pages = createPages(300);

    render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={pages}
        onSelectedPagesByCheckboxesChanged={onChanged}
        {...noopControls}
      />,
    );

    // A row near the top and one far below any rendered range.
    act(() => {
      searchResultListSpy.lastProps?.onCheckboxChanged?.(true, 'p0');
      searchResultListSpy.lastProps?.onCheckboxChanged?.(true, 'p250');
    });
    expect(onChanged).toHaveBeenLastCalledWith(2, 300);

    const { result } = renderHook(() =>
      usePageDeleteModalForBulkDeletion(pages, ref),
    );
    act(() => {
      result.current();
    });
    expect(deleteModalSpy.open).toHaveBeenCalledWith(
      [pages[0], pages[250]],
      expect.anything(),
    );
  });

  it('returns the whole selection right after selectAll, before re-rendering', () => {
    // SearchPage reads the selected count this way after the select-all checkbox.
    const ref = createRef<SelectableRef>();
    render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={createPages(3)}
        {...noopControls}
      />,
    );

    let sizeRightAfter: number | undefined;
    act(() => {
      ref.current?.selectAll();
      sizeRightAfter = ref.current?.getSelectedPageIds?.().size;
    });

    expect(sizeRightAfter).toBe(3);
  });

  it('selectAll selects every loaded page even though the list reaches only mounted rows (Req 9.2)', () => {
    const ref = createRef<SelectableRef>();

    render(
      <SearchPageBase
        ref={ref}
        resetKey="search-1"
        pages={createPages(300)}
        {...noopControls}
      />,
    );

    act(() => {
      ref.current?.selectAll();
    });

    expect(ref.current?.getSelectedPageIds?.().size).toBe(300);
    expect(searchResultListSpy.lastProps?.selectedPageIds?.has('p299')).toBe(
      true,
    );
  });

  it('passes an unknown list size (-1) while more results can still be loaded', () => {
    render(
      <SearchPageBase
        resetKey="search-1"
        pages={createPages(20)}
        infiniteScroll={createInfiniteScrollProps()}
        {...noopControls}
      />,
    );

    expect(searchResultListSpy.lastProps?.listSize).toBe(-1);
  });

  it('passes the loaded count as the list size once the end is reached', () => {
    const { rerender } = render(
      <SearchPageBase
        resetKey="search-1"
        pages={createPages(20)}
        infiniteScroll={createInfiniteScrollProps()}
        {...noopControls}
      />,
    );

    rerender(
      <SearchPageBase
        resetKey="search-1"
        pages={createPages(25)}
        infiniteScroll={createInfiniteScrollProps({ hasLoadedAll: true })}
        {...noopControls}
      />,
    );

    expect(searchResultListSpy.lastProps?.listSize).toBe(25);
  });

  it('keeps the list size unknown (-1) while loading the next chunk has failed', () => {
    render(
      <SearchPageBase
        resetKey="search-1"
        pages={createPages(20)}
        infiniteScroll={createInfiniteScrollProps({
          hasLoadedAll: false,
          hasError: true,
        })}
        {...noopControls}
      />,
    );

    expect(searchResultListSpy.lastProps?.listSize).toBe(-1);
  });

  it('keeps the loaded count as the list size when a revalidation fails after every result was loaded', () => {
    render(
      <SearchPageBase
        resetKey="search-1"
        pages={createPages(20)}
        infiniteScroll={createInfiniteScrollProps({
          hasLoadedAll: true,
          hasError: true,
        })}
        {...noopControls}
      />,
    );

    expect(searchResultListSpy.lastProps?.listSize).toBe(20);
  });

  it('passes the loaded count as the list size on the legacy pager path', () => {
    render(
      <SearchPageBase
        resetKey="search-1"
        pages={createPages(20)}
        {...noopControls}
      />,
    );

    expect(searchResultListSpy.lastProps?.listSize).toBe(20);
  });
});

describe('usePageDeleteModalForBulkDeletion (accumulated list)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('opens the delete modal with only the selected pages from the accumulated list', () => {
    const pages = [createPage('a'), createPage('b'), createPage('c')];
    const ref: React.MutableRefObject<
      (ISelectableAll & IReturnSelectedPageIds) | null
    > = {
      current: {
        selectAll: vi.fn(),
        deselectAll: vi.fn(),
        getSelectedPageIds: () => new Set(['a', 'c']),
      },
    };

    const { result } = renderHook(() =>
      usePageDeleteModalForBulkDeletion(pages, ref),
    );

    act(() => {
      result.current();
    });

    expect(deleteModalSpy.open).toHaveBeenCalledTimes(1);
    const openedPages = deleteModalSpy.open.mock
      .calls[0][0] as IPageWithSearchMeta[];
    expect(openedPages.map((p) => p.data._id)).toEqual(['a', 'c']);
  });

  it('does not open the modal when the accumulated list is undefined', () => {
    const ref: React.MutableRefObject<
      (ISelectableAll & IReturnSelectedPageIds) | null
    > = {
      current: {
        selectAll: vi.fn(),
        deselectAll: vi.fn(),
        getSelectedPageIds: () => new Set(['a']),
      },
    };

    const { result } = renderHook(() =>
      usePageDeleteModalForBulkDeletion(undefined, ref),
    );

    act(() => {
      result.current();
    });

    expect(deleteModalSpy.open).not.toHaveBeenCalled();
  });
});

describe('SearchPageBase slots', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchResultListSpy.lastProps = undefined;
    previewSpy.lastProps = undefined;
  });

  describe('renderPreviewBody', () => {
    it('is not wired into the preview when omitted', () => {
      render(
        <SearchPageBase
          resetKey="s"
          pages={[createPage('a')]}
          {...noopControls}
        />,
      );

      expect(previewSpy.lastProps?.pageWithMeta.data._id).toBe('a');
      expect(previewSpy.lastProps?.renderBody).toBeUndefined();
    });

    it('wraps the preview body of the selected page', () => {
      const renderPreviewBody = vi.fn(
        (page: IPageWithSearchMeta, body: React.ReactNode) => (
          <section data-testid="wrapper" data-page-id={page.data._id}>
            {body}
          </section>
        ),
      );

      const { getByTestId } = render(
        <SearchPageBase
          resetKey="s"
          pages={[createPage('a'), createPage('b')]}
          renderPreviewBody={renderPreviewBody}
          {...noopControls}
        />,
      );

      // the first result is previewed initially
      const wrapper = getByTestId('wrapper');
      expect(wrapper.getAttribute('data-page-id')).toBe('a');
      expect(wrapper.contains(getByTestId('preview-body'))).toBe(true);
    });
  });

  describe('renderResultList', () => {
    const swrInfiniteResponse =
      mock<SWRInfiniteResponse<IFormattedSearchResult, Error>>();
    const infiniteScroll = {
      swrInfiniteResponse,
      hasLoadedAll: true,
      hasError: false,
      onRetry: vi.fn(),
    };

    it('replaces SearchResultList inside the infinite scroll with the given list', () => {
      const pages = [createPage('a'), createPage('b')];
      const renderResultList = vi.fn(
        (props: { pages: IPageWithSearchMeta[] }) => (
          <ul data-testid="custom-list">{props.pages.length}</ul>
        ),
      );

      const { getByTestId } = render(
        <SearchPageBase
          resetKey="s"
          pages={pages}
          infiniteScroll={infiniteScroll}
          renderResultList={renderResultList}
          {...noopControls}
        />,
      );

      const custom = getByTestId('custom-list');
      expect(getByTestId('infinite-scroll').contains(custom)).toBe(true);
      expect(custom.textContent).toBe('2');
      expect(searchResultListSpy.lastProps).toBeUndefined();
      expect(renderResultList).toHaveBeenCalledWith(
        expect.objectContaining({ pages, selectedPageId: 'a' }),
      );
    });

    it('lets the given list switch the preview through onPageSelected', () => {
      let selectPage: ((page: IPageWithSearchMeta) => void) | undefined;
      const pages = [createPage('a'), createPage('b')];

      render(
        <SearchPageBase
          resetKey="s"
          pages={pages}
          infiniteScroll={infiniteScroll}
          renderResultList={(props) => {
            selectPage = props.onPageSelected;
            return <div data-selected={props.selectedPageId} />;
          }}
          {...noopControls}
        />,
      );
      expect(previewSpy.lastProps?.pageWithMeta.data._id).toBe('a');

      act(() => {
        selectPage?.(pages[1]);
      });

      expect(previewSpy.lastProps?.pageWithMeta.data._id).toBe('b');
    });
  });
});
