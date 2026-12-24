// @vitest-environment happy-dom

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createStore, Provider } from 'jotai';
import { mock } from 'vitest-mock-extended';

import type { IPageWithSearchMeta } from '~/interfaces/search';

import type { IAttachmentHit } from '../../../interfaces/attachment-search';
import { useAttachmentHits } from '../../hooks/use-attachment-hits';
import type {
  AttachmentHitsContext,
  AttachmentHitsState,
  AttachmentMatch,
} from '../../interfaces';
import { attachmentHitsModalAtom } from '../../states/attachment-hits-modal';
import { AttachmentHitsModal } from './AttachmentHitsModal';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));
vi.mock('../../hooks/use-attachment-hits', () => ({
  useAttachmentHits: vi.fn(),
}));

const PAGE_ID = 'page-1';
const page = mock<IPageWithSearchMeta>({
  data: { _id: PAGE_ID, path: '/Projects/Reports/Q3 summary' },
});
const context: AttachmentHitsContext = {
  query: 'report',
  groupOf: new Map([[PAGE_ID, [PAGE_ID]]]),
};

const hit = (attachmentId: string): IAttachmentHit => ({
  attachmentId,
  pageId: PAGE_ID,
  fileName: `${attachmentId}-stored`,
  originalName: `${attachmentId}.pdf`,
  fileFormat: 'text/plain',
  fileSize: 100,
  snippets: [{ text: `${attachmentId} snippet`, highlighted: true }],
  pageNumber: null,
  label: null,
});

const pinnedMatch = (attachmentId: string): AttachmentMatch => ({
  attachmentId,
  pageId: PAGE_ID,
  best: hit(attachmentId),
});

const loaded = (...ids: string[]): AttachmentHitsState => ({
  status: 'loaded',
  hits: ids.map(hit),
});

const renderModal = (
  state: AttachmentHitsState,
  open: { pinned: AttachmentMatch | null } | null,
) => {
  vi.mocked(useAttachmentHits).mockReturnValue(state);
  const store = createStore();
  if (open != null) {
    store.set(attachmentHitsModalAtom, { page, pinned: open.pinned });
  }
  render(
    <Provider store={store}>
      <AttachmentHitsModal context={context} />
    </Provider>,
  );
  return store;
};

describe('AttachmentHitsModal', () => {
  it('renders nothing while the atom is null', () => {
    renderModal(loaded('a'), null);

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/\.pdf/)).toBeNull();
  });

  it('shows the heading with the count, the page path and name, and the matches', () => {
    renderModal(loaded('a', 'b'), { pinned: null });

    const dialog = screen.getByRole('dialog');
    const heading = within(dialog).getByRole('heading');
    expect(heading).toHaveTextContent(
      'search_result.attachment_search.tab_title',
    );
    expect(
      within(heading).getByText(
        'search_result.attachment_search.count_exact {"count":2}',
      ),
    ).toHaveClass('badge');
    expect(within(dialog).getByText('Projects')).toBeTruthy();
    expect(within(dialog).getByText('Reports')).toBeTruthy();
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(2);
  });

  it('links the page name to the page', () => {
    renderModal(loaded('a'), { pinned: null });

    const link = within(screen.getByRole('dialog')).getByRole('link', {
      name: 'Q3 summary',
    });
    expect(link.getAttribute('href')).toContain(PAGE_ID);
  });

  it('lists the pinned attachment first and counts it once', () => {
    renderModal(loaded('a', 'b'), { pinned: pinnedMatch('pinned') });

    const dialog = screen.getByRole('dialog');
    const heading = within(dialog).getByRole('heading');
    expect(heading).toHaveTextContent(
      'search_result.attachment_search.tab_title',
    );
    expect(
      within(heading).getByText(
        'search_result.attachment_search.count_exact {"count":3}',
      ),
    ).toHaveClass('badge');
    const titles = within(dialog)
      .getAllByRole('listitem')
      .map(
        (item) =>
          within(item)
            .getByTitle(/\.pdf$/)
            .getAttribute('title') ?? '',
      );
    expect(titles).toEqual(['pinned.pdf', 'a.pdf', 'b.pdf']);
  });

  it('has no page operations such as like or bookmark', () => {
    renderModal(loaded('a'), { pinned: null });

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: /like/i })).toBeNull();
    expect(
      within(dialog).queryByRole('button', { name: /bookmark/i }),
    ).toBeNull();
    // The only button is the header's close button.
    expect(within(dialog).getAllByRole('button')).toHaveLength(1);
  });

  it('empties the atom when the header close button is pressed', async () => {
    const store = renderModal(loaded('a'), { pinned: null });

    await userEvent.click(screen.getByRole('button', { name: /close/i }));

    expect(store.get(attachmentHitsModalAtom)).toBeNull();
  });
});
