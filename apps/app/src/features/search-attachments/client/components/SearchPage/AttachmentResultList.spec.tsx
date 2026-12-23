// @vitest-environment happy-dom

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createStore, Provider } from 'jotai';
import { mock } from 'vitest-mock-extended';

import {
  stubVirtualListLayout,
  type VirtualListLayoutStub,
} from '~/features/search/client/components/SearchPage/test-utils/virtual-list-layout-stub';
import type { IPageWithSearchMeta } from '~/interfaces/search';

import type { IAttachmentHit } from '../../../interfaces/attachment-search';
import type { AttachmentMatch } from '../../interfaces';
import { attachmentHitsModalAtom } from '../../states/attachment-hits-modal';
import { attachmentPreviewFocusAtom } from '../../states/attachment-preview-focus';
import { AttachmentResultList } from './AttachmentResultList';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));
vi.mock('~/states/ui/device', () => ({
  useDeviceLargerThanLg: vi.fn(),
}));

const { useDeviceLargerThanLg } = await import('~/states/ui/device');

const hit = (
  pageId: string,
  attachmentId: string,
  overrides: Partial<IAttachmentHit> = {},
): IAttachmentHit => ({
  attachmentId,
  pageId,
  fileName: `${attachmentId}-stored`,
  originalName: `${attachmentId}.pdf`,
  fileFormat: 'application/pdf',
  fileSize: 100,
  snippets: [{ text: `${attachmentId} snippet`, highlighted: true }],
  pageNumber: 1,
  label: '1',
  ...overrides,
});

const pageWith = (
  pageId: string,
  attachmentHits: IAttachmentHit[],
): IPageWithSearchMeta =>
  mock<IPageWithSearchMeta>({
    data: { _id: pageId, path: `/docs/${pageId}` },
    meta: { attachmentHits },
  });

const matchOf = (best: IAttachmentHit): AttachmentMatch => ({
  attachmentId: best.attachmentId,
  pageId: best.pageId,
  best,
});

const givenLg = (isLg: boolean): void => {
  vi.mocked(useDeviceLargerThanLg).mockReturnValue([isLg, vi.fn()]);
};

let layout: VirtualListLayoutStub;
beforeEach(() => {
  givenLg(true);
  layout = stubVirtualListLayout({ viewportHeight: 1000, rowHeight: 50 });
});
afterEach(() => {
  layout.restore();
});

const renderList = (
  pages: IPageWithSearchMeta[],
  options: {
    selectedPageId?: string;
    hasLoadedAll?: boolean;
    store?: ReturnType<typeof createStore>;
  } = {},
) => {
  const store = options.store ?? createStore();
  const onPageSelected = vi.fn();
  render(
    <Provider store={store}>
      <AttachmentResultList
        pages={pages}
        scrollElement={layout.scrollElement}
        selectedPageId={options.selectedPageId}
        onPageSelected={onPageSelected}
        hasLoadedAll={options.hasLoadedAll ?? true}
      />
    </Provider>,
  );
  return { store, onPageSelected };
};

const rowButtonOf = (attachmentId: string): HTMLElement =>
  screen.getByRole('button', {
    name: new RegExp(`"fileName":"${attachmentId}\\.pdf"`),
  });

describe('AttachmentResultList', () => {
  it('shows one row per attachment, with only the best place of an attachment that matched in several', () => {
    const page1 = pageWith('p1', [
      hit('p1', 'a', {
        snippets: [{ text: 'first place', highlighted: true }],
      }),
      hit('p1', 'a', {
        snippets: [{ text: 'second place', highlighted: true }],
        label: '7',
        pageNumber: 7,
      }),
      hit('p1', 'b'),
    ]);
    renderList([page1, pageWith('p2', [hit('p2', 'c')])]);

    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    const rowA = rowButtonOf('a');
    expect(rowA.textContent).toContain('first place');
    expect(rowA.textContent).not.toContain('second place');
    // Neither the other place nor a count of other places is shown.
    expect(rowA.textContent).not.toContain('"pageNumber":"7"');
    expect(rowA.textContent).not.toContain('+1');
  });

  it('shows that only the file name matched', () => {
    renderList([pageWith('p1', [hit('p1', 'a', { snippets: [] })])]);

    expect(rowButtonOf('a').textContent).toContain(
      'search_result.attachment_search.filename_only_match',
    );
  });

  it('has no selection checkbox', () => {
    renderList([pageWith('p1', [hit('p1', 'a'), hit('p1', 'b')])]);

    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('renders only the rows in view plus five on each side', () => {
    layout.restore();
    layout = stubVirtualListLayout({ viewportHeight: 100, rowHeight: 50 });
    const hits = Array.from({ length: 30 }, (_, i) => hit('p1', `f${i}`));
    renderList([pageWith('p1', hits)]);

    // Two rows in view, five after (none before at the top).
    expect(screen.getAllByRole('listitem')).toHaveLength(7);
  });

  it('tells assistive technology each row position and the number of rows', () => {
    renderList([
      pageWith('p1', [hit('p1', 'a')]),
      pageWith('p2', [hit('p2', 'b')]),
    ]);

    const items = screen.getAllByRole('listitem');
    expect(items.map((li) => li.getAttribute('aria-posinset'))).toEqual([
      '1',
      '2',
    ]);
    expect(items.map((li) => li.getAttribute('aria-setsize'))).toEqual([
      '2',
      '2',
    ]);
  });

  it('reports an unknown number of rows while more can load', () => {
    renderList([pageWith('p1', [hit('p1', 'a')])], { hasLoadedAll: false });

    expect(screen.getByRole('listitem').getAttribute('aria-setsize')).toBe(
      '-1',
    );
  });

  describe('at lg and above', () => {
    it('selects the parent page and opens its attachment matches with the clicked attachment first', async () => {
      const b = hit('p1', 'b');
      const page1 = pageWith('p1', [hit('p1', 'a'), b]);
      const { store, onPageSelected } = renderList([page1]);

      await userEvent.click(within(rowButtonOf('b')).getByText('b snippet'));

      expect(onPageSelected).toHaveBeenCalledExactlyOnceWith(page1);
      expect(store.get(attachmentPreviewFocusAtom)).toEqual({
        pageId: 'p1',
        tab: 'attachments',
        pinned: matchOf(b),
      });
      expect(store.get(attachmentHitsModalAtom)).toBeNull();
    });

    it('selects the row with Enter', async () => {
      const page1 = pageWith('p1', [hit('p1', 'a')]);
      const { onPageSelected } = renderList([page1]);

      rowButtonOf('a').focus();
      await userEvent.keyboard('{Enter}');

      expect(onPageSelected).toHaveBeenCalledExactlyOnceWith(page1);
    });

    it('highlights the pinned attachment row of the selected page', () => {
      const b = hit('p1', 'b');
      const store = createStore();
      store.set(attachmentPreviewFocusAtom, {
        pageId: 'p1',
        tab: 'attachments',
        pinned: matchOf(b),
      });
      renderList([pageWith('p1', [hit('p1', 'a'), b])], {
        selectedPageId: 'p1',
        store,
      });

      expect(rowButtonOf('a').classList.contains('active')).toBe(false);
      expect(rowButtonOf('b').classList.contains('active')).toBe(true);
    });

    it('highlights the first row of the selected page when nothing is pinned', () => {
      renderList(
        [
          pageWith('p1', [hit('p1', 'a')]),
          pageWith('p2', [hit('p2', 'b'), hit('p2', 'c')]),
        ],
        { selectedPageId: 'p2' },
      );

      expect(rowButtonOf('a').classList.contains('active')).toBe(false);
      expect(rowButtonOf('b').classList.contains('active')).toBe(true);
      expect(rowButtonOf('c').classList.contains('active')).toBe(false);
    });

    it('ignores a pin left for another page', () => {
      const store = createStore();
      store.set(attachmentPreviewFocusAtom, {
        pageId: 'p1',
        tab: 'attachments',
        pinned: matchOf(hit('p1', 'a')),
      });
      renderList(
        [pageWith('p1', [hit('p1', 'a')]), pageWith('p2', [hit('p2', 'b')])],
        { selectedPageId: 'p2', store },
      );

      expect(rowButtonOf('a').classList.contains('active')).toBe(false);
      expect(rowButtonOf('b').classList.contains('active')).toBe(true);
    });
  });

  describe('below lg', () => {
    beforeEach(() => {
      givenLg(false);
    });

    it('opens the modal with the clicked attachment first, without selecting the page', async () => {
      const b = hit('p1', 'b');
      const page1 = pageWith('p1', [hit('p1', 'a'), b]);
      const { store, onPageSelected } = renderList([page1]);

      await userEvent.click(within(rowButtonOf('b')).getByText('b snippet'));

      expect(store.get(attachmentHitsModalAtom)).toEqual({
        page: page1,
        pinned: matchOf(b),
      });
      expect(onPageSelected).not.toHaveBeenCalled();
      expect(store.get(attachmentPreviewFocusAtom)).toBeNull();
    });
  });
});
