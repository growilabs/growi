import { createRef } from 'react';
import type { IPageHasId, IUser } from '@growi/core';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mock } from 'vitest-mock-extended';

import type { ISelectable } from '~/client/interfaces/selectable-all';
import type { IPageWithSearchMeta } from '~/interfaces/search';

import {
  PageListItemL,
  type TruncatedAncestorPathRenderer,
} from './PageListItemL';

// Row-level collaborators are stubbed: this spec covers the ancestor-path
// rendering branches and the <li> / checkbox contract that the virtualized
// list relies on, not menus, SWR or modals.
vi.mock('~/states/ui/device', () => ({
  useDeviceLargerThanLg: vi.fn(() => [true]),
}));
vi.mock('~/states/ui/modal/page-delete', () => ({
  usePageDeleteModalActions: vi.fn(() => ({ open: vi.fn() })),
}));
vi.mock('~/states/ui/modal/page-duplicate', () => ({
  usePageDuplicateModalActions: vi.fn(() => ({ open: vi.fn() })),
}));
vi.mock('~/states/ui/modal/page-rename', () => ({
  usePageRenameModalActions: vi.fn(() => ({ open: vi.fn() })),
}));
vi.mock('~/states/ui/modal/put-back-page', () => ({
  usePutBackPageModalActions: vi.fn(() => ({ open: vi.fn() })),
}));
vi.mock('~/stores/bookmark', () => ({
  useSWRMUTxCurrentUserBookmarks: vi.fn(() => ({ trigger: vi.fn() })),
}));
vi.mock('~/stores/page', () => ({
  useSWRxPageInfo: vi.fn(() => ({ data: undefined })),
  useSWRMUTxPageInfo: vi.fn(() => ({ trigger: vi.fn() })),
}));
vi.mock('~/client/services/page-operation', () => ({
  bookmark: vi.fn(),
  unbookmark: vi.fn(),
  unlink: vi.fn(),
}));
vi.mock('~/client/util/toastr', () => ({
  toastError: vi.fn(),
}));
vi.mock('~/client/components/Common/Dropdown/PageItemControl', () => ({
  PageItemControl: () => null,
}));
vi.mock('@growi/ui/dist/components', () => ({
  PageListMeta: () => null,
  UserPicture: () => null,
}));
vi.mock('next-i18next', () => ({
  useTranslation: vi.fn(() => ({ t: (key: string) => key })),
}));

// A plain data object (not mock<T>()) so fields the component starts reading
// later are not silently backed by truthy auto-stubs.
const createPageData = (overrides: Partial<IPageHasId> = {}): IPageHasId => ({
  _id: 'page123',
  path: '/A/B/C',
  status: 'published',
  tags: [],
  createdAt: new Date('2024-01-01T00:00:00.000Z'),
  updatedAt: new Date('2024-01-01T00:00:00.000Z'),
  seenUsers: [],
  parent: null,
  descendantCount: 0,
  isEmpty: false,
  grant: 1,
  grantedUsers: [],
  grantedGroups: [],
  liker: [],
  commentCount: 0,
  slackChannels: '',
  deleteUser: 'user123',
  deletedAt: new Date('2024-01-01T00:00:00.000Z'),
  ...overrides,
});

const createPageWithMeta = (
  pageData: IPageHasId,
  highlightedPath?: string,
): IPageWithSearchMeta => ({
  data: pageData,
  meta: {
    elasticSearchResult:
      highlightedPath != null ? { highlightedPath } : undefined,
  },
});

const em = (text: string): string =>
  `<em class="highlighted-keyword">${text}</em>`;

// Echoes what PageListItemL hands to the injected renderer.
const renderAncestorPathStub: TruncatedAncestorPathRenderer = (
  path,
  highlightedPath,
) => <span>{`ancestor-row:${path}|${highlightedPath ?? ''}`}</span>;

// The title row links to the page's permalink (returnPathForURL).
const getTitleLink = (container: HTMLElement, pageId: string) =>
  container.querySelector(`a[href="/${pageId}"]`);

const PAGE_ID = 'page-a';

const createPage = (): IPageWithSearchMeta => ({
  data: mock<IPageHasId>({
    _id: PAGE_ID,
    path: '/parent/page-a',
    liker: [],
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    lastUpdateUser: mock<IUser>(),
  }),
});

const getListItem = (): HTMLElement => {
  const listItem = screen.getByTestId('page-list-item-L').closest('li');
  if (listItem == null) {
    throw new Error('PageListItemL did not render an <li>');
  }
  return listItem;
};

describe('PageListItemL', () => {
  describe('when renderTruncatedAncestorPath is omitted (default)', () => {
    it('renders every ancestor as its own link', () => {
      render(
        <PageListItemL
          page={createPageWithMeta(createPageData({ path: '/A/B/C' }))}
          isReadOnlyUser={false}
        />,
      );

      expect(screen.getByRole('link', { name: 'A' })).toHaveAttribute(
        'href',
        '/A',
      );
      expect(screen.getByRole('link', { name: 'B' })).toHaveAttribute(
        'href',
        '/A/B',
      );
    });

    it('renders the checkbox and reports the checked state via onCheckboxChanged', () => {
      const onCheckboxChanged = vi.fn();
      render(
        <PageListItemL
          page={createPageWithMeta(createPageData())}
          isReadOnlyUser={false}
          onCheckboxChanged={onCheckboxChanged}
        />,
      );

      fireEvent.click(screen.getByTestId('cb-select'));

      expect(onCheckboxChanged).toHaveBeenCalledWith(true, 'page123');
    });

    it('triggers onClickItem when the row is clicked', () => {
      const onClickItem = vi.fn();
      render(
        <PageListItemL
          page={createPageWithMeta(createPageData())}
          isReadOnlyUser={false}
          onClickItem={onClickItem}
        />,
      );

      fireEvent.click(screen.getByTestId('page-list-item-L'));

      expect(onClickItem).toHaveBeenCalledWith('page123');
    });

    it('shows the old (non-bundled) page name for a date-suffixed path', () => {
      const { container } = render(
        <PageListItemL
          page={createPageWithMeta(
            createPageData({ _id: 'p1', path: '/A/B/2024/01/15' }),
          )}
          isReadOnlyUser={false}
        />,
      );

      expect(getTitleLink(container, 'p1')?.textContent).toBe('15');
    });

    it('keeps the page-name highlight when an ancestor is highlighted too', () => {
      // Requirement 8.1: the opt-in page-name logic must not leak into the default path.
      const { container } = render(
        <PageListItemL
          page={createPageWithMeta(
            createPageData({ _id: 'p5', path: '/foo/bar/foo' }),
            `/${em('foo')}/bar/${em('foo')}`,
          )}
          isReadOnlyUser={false}
        />,
      );

      const highlight = getTitleLink(container, 'p5')?.querySelector('em');
      expect(highlight?.textContent).toBe('foo');
    });
  });

  describe('when renderTruncatedAncestorPath is provided', () => {
    it('renders the ancestor path through the injected renderer instead of per-ancestor links', () => {
      render(
        <PageListItemL
          page={createPageWithMeta(
            createPageData({ path: '/A/B/C' }),
            `/A/${em('B')}/C`,
          )}
          isReadOnlyUser={false}
          renderTruncatedAncestorPath={renderAncestorPathStub}
        />,
      );

      expect(
        screen.getByText(`ancestor-row:/A/B/C|/A/${em('B')}/C`),
      ).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'A' })).toBeNull();
    });

    it('places the injected ancestor path directly in the flex row, without a wrapper of its own', () => {
      render(
        <PageListItemL
          page={createPageWithMeta(createPageData({ path: '/A/B/C' }))}
          isReadOnlyUser={false}
          renderTruncatedAncestorPath={renderAncestorPathStub}
        />,
      );

      // The truncated path sizes itself as a flex item of this row; a wrapper
      // in between would decide its width instead.
      const ancestorRow = screen.getByText('ancestor-row:/A/B/C|');
      expect(ancestorRow.parentElement).toHaveClass('d-flex');
    });

    it('bundles a trailing date into a single page name in the title row', () => {
      const { container } = render(
        <PageListItemL
          page={createPageWithMeta(
            createPageData({ _id: 'p2', path: '/A/B/2024/01/15' }),
          )}
          isReadOnlyUser={false}
          renderTruncatedAncestorPath={renderAncestorPathStub}
        />,
      );

      expect(getTitleLink(container, 'p2')?.textContent).toBe('2024/01/15');
    });

    it('keeps the page-name highlight when an ancestor is highlighted too (Requirement 6.1)', () => {
      const { container } = render(
        <PageListItemL
          page={createPageWithMeta(
            createPageData({ _id: 'p6', path: '/foo/bar/foo' }),
            `/${em('foo')}/bar/${em('foo')}`,
          )}
          isReadOnlyUser={false}
          renderTruncatedAncestorPath={renderAncestorPathStub}
        />,
      );

      const highlight = getTitleLink(container, 'p6')?.querySelector('em');
      expect(highlight?.textContent).toBe('foo');
    });

    it('keeps the highlight inside a bundled date page name', () => {
      const { container } = render(
        <PageListItemL
          page={createPageWithMeta(
            createPageData({ _id: 'p3', path: '/A/B/2024/01/15' }),
            `/A/B/${em('2024')}/01/15`,
          )}
          isReadOnlyUser={false}
          renderTruncatedAncestorPath={renderAncestorPathStub}
        />,
      );

      const titleLink = getTitleLink(container, 'p3');
      expect(titleLink?.textContent).toBe('2024/01/15');
      expect(titleLink?.querySelector('em')?.textContent).toBe('2024');
    });

    it('falls back to the plain bundled page name when the highlight spans the date separators', () => {
      const { container } = render(
        <PageListItemL
          page={createPageWithMeta(
            createPageData({ _id: 'p4', path: '/A/B/2024/01/15' }),
            `/A/B/${em('2024/01/15')}`,
          )}
          isReadOnlyUser={false}
          renderTruncatedAncestorPath={renderAncestorPathStub}
        />,
      );

      const titleLink = getTitleLink(container, 'p4');
      expect(titleLink?.textContent).toBe('2024/01/15');
      expect(titleLink?.querySelector('em')).toBeNull();
    });

    it('still supports checkbox selection and row click', () => {
      const onCheckboxChanged = vi.fn();
      const onClickItem = vi.fn();
      render(
        <PageListItemL
          page={createPageWithMeta(createPageData())}
          isReadOnlyUser={false}
          renderTruncatedAncestorPath={renderAncestorPathStub}
          onCheckboxChanged={onCheckboxChanged}
          onClickItem={onClickItem}
        />,
      );

      fireEvent.click(screen.getByTestId('cb-select'));
      expect(onCheckboxChanged).toHaveBeenCalledWith(true, 'page123');

      fireEvent.click(screen.getByTestId('page-list-item-L'));
      expect(onClickItem).toHaveBeenCalledWith('page123');
    });
  });

  describe('isInitiallyChecked', () => {
    it('renders the checkbox checked when isInitiallyChecked is true', () => {
      render(
        <PageListItemL
          page={createPage()}
          isReadOnlyUser={false}
          onCheckboxChanged={vi.fn()}
          isInitiallyChecked
        />,
      );

      expect(screen.getByTestId('cb-select')).toBeChecked();
    });

    it('renders the checkbox unchecked when isInitiallyChecked is false or omitted', () => {
      const { unmount } = render(
        <PageListItemL
          page={createPage()}
          isReadOnlyUser={false}
          onCheckboxChanged={vi.fn()}
          isInitiallyChecked={false}
        />,
      );
      expect(screen.getByTestId('cb-select')).not.toBeChecked();
      unmount();

      render(
        <PageListItemL
          page={createPage()}
          isReadOnlyUser={false}
          onCheckboxChanged={vi.fn()}
        />,
      );
      expect(screen.getByTestId('cb-select')).not.toBeChecked();
    });

    it('still lets the user toggle an initially checked checkbox and reports the change', async () => {
      const user = userEvent.setup();
      const onCheckboxChanged = vi.fn();
      render(
        <PageListItemL
          page={createPage()}
          isReadOnlyUser={false}
          onCheckboxChanged={onCheckboxChanged}
          isInitiallyChecked
        />,
      );

      await user.click(screen.getByTestId('cb-select'));

      expect(screen.getByTestId('cb-select')).not.toBeChecked();
      expect(onCheckboxChanged).toHaveBeenCalledExactlyOnceWith(false, PAGE_ID);
    });

    it('keeps the imperative select/deselect handle working', () => {
      const selectableRef = createRef<ISelectable>();
      render(
        <PageListItemL
          ref={selectableRef}
          page={createPage()}
          isReadOnlyUser={false}
          onCheckboxChanged={vi.fn()}
          isInitiallyChecked={false}
        />,
      );

      selectableRef.current?.select();
      expect(screen.getByTestId('cb-select')).toBeChecked();

      selectableRef.current?.deselect();
      expect(screen.getByTestId('cb-select')).not.toBeChecked();
    });
  });

  describe('list item attributes for virtualization', () => {
    it('attaches listItemRef to the rendered <li>', () => {
      const listItemRef = createRef<HTMLLIElement>();
      render(
        <PageListItemL
          page={createPage()}
          isReadOnlyUser={false}
          listItemRef={listItemRef}
        />,
      );

      expect(listItemRef.current).toBe(getListItem());
    });

    it('exposes the position and set size on the <li>', () => {
      render(
        <PageListItemL
          page={createPage()}
          isReadOnlyUser={false}
          listItemIndex={4}
          listSize={10}
        />,
      );

      const listItem = getListItem();
      expect(listItem).toHaveAttribute('data-index', '4');
      expect(listItem).toHaveAttribute('aria-posinset', '5');
      expect(listItem).toHaveAttribute('aria-setsize', '10');
    });

    it('passes an unknown set size (-1) through as-is', () => {
      render(
        <PageListItemL
          page={createPage()}
          isReadOnlyUser={false}
          listItemIndex={0}
          listSize={-1}
        />,
      );

      const listItem = getListItem();
      expect(listItem).toHaveAttribute('data-index', '0');
      expect(listItem).toHaveAttribute('aria-posinset', '1');
      expect(listItem).toHaveAttribute('aria-setsize', '-1');
    });

    it('renders no virtualization attributes when the new props are omitted', () => {
      render(<PageListItemL page={createPage()} isReadOnlyUser={false} />);

      const listItem = getListItem();
      expect(listItem).not.toHaveAttribute('data-index');
      expect(listItem).not.toHaveAttribute('aria-posinset');
      expect(listItem).not.toHaveAttribute('aria-setsize');
    });
  });

  describe('renderSnippetAside', () => {
    const SNIPPET = 'snippet body text';
    const createPageWithSnippet = (): IPageWithSearchMeta => ({
      data: createPageData({ _id: 'p-aside' }),
      meta: { elasticSearchResult: { snippet: SNIPPET } },
    });
    const getSnippetArea = (): HTMLElement => {
      const area = screen.getByText(SNIPPET).closest('.page-list-snippet');
      if (!(area instanceof HTMLElement)) {
        throw new Error('snippet area not found');
      }
      return area;
    };

    it('renders the same snippet DOM as before when it is omitted', () => {
      render(
        <PageListItemL page={createPageWithSnippet()} isReadOnlyUser={false} />,
      );

      const area = getSnippetArea();
      expect(area.parentElement).toHaveClass('px-md-4');
      expect(area).not.toHaveAttribute('style');
    });

    it('shows the element it returns to the right of the snippet, built from the row page', () => {
      const page = createPageWithSnippet();
      render(
        <PageListItemL
          page={page}
          isReadOnlyUser={false}
          renderSnippetAside={(p) => (
            <button type="button">{`aside-for-${p.data._id}`}</button>
          )}
        />,
      );

      const aside = screen.getByRole('button', { name: 'aside-for-p-aside' });
      const row = getSnippetArea().parentElement;
      expect(row).toHaveClass('d-flex');
      expect(row).toContainElement(aside);
      expect(
        getSnippetArea().compareDocumentPosition(aside) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('fixes the snippet area to two lines of height when given', () => {
      render(
        <PageListItemL
          page={createPageWithSnippet()}
          isReadOnlyUser={false}
          renderSnippetAside={() => null}
        />,
      );

      expect(getSnippetArea().style.minHeight).toBe('3em');
      expect(getSnippetArea().style.boxSizing).toBe('content-box');
    });
  });
});
