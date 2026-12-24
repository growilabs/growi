// @vitest-environment happy-dom

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createStore, Provider } from 'jotai';
import { mock } from 'vitest-mock-extended';

import type { IPageWithSearchMeta } from '~/interfaces/search';

import type { IAttachmentHit } from '../../../interfaces/attachment-search';
import { ATTACHMENT_HITS_PER_PAGE } from '../../../interfaces/attachment-search';
import { useAttachmentHits } from '../../hooks/use-attachment-hits';
import type {
  AttachmentHitsContext,
  AttachmentHitsState,
} from '../../interfaces';
import { attachmentHitsModalAtom } from '../../states/attachment-hits-modal';
import { attachmentPreviewFocusAtom } from '../../states/attachment-preview-focus';
import { AttachmentMatchButton } from './AttachmentMatchButton';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));
vi.mock('~/states/ui/device', () => ({
  useDeviceLargerThanLg: vi.fn(),
}));
vi.mock('../../hooks/use-attachment-hits', () => ({
  useAttachmentHits: vi.fn(),
}));

const { useDeviceLargerThanLg } = await import('~/states/ui/device');

const PAGE_ID = 'page-1';
const page = mock<IPageWithSearchMeta>({ data: { _id: PAGE_ID } });
const context: AttachmentHitsContext = {
  query: 'report',
  groupOf: new Map([[PAGE_ID, [PAGE_ID]]]),
};

const hit = (attachmentId: string): IAttachmentHit => ({
  attachmentId,
  pageId: PAGE_ID,
  fileName: `${attachmentId}.pdf`,
  originalName: `${attachmentId}.pdf`,
  fileFormat: 'application/pdf',
  fileSize: 100,
  snippets: [{ text: 'match', highlighted: true }],
  pageNumber: 1,
  label: null,
});

const givenHits = (state: AttachmentHitsState): void => {
  vi.mocked(useAttachmentHits).mockReturnValue(state);
};
const givenLg = (isLg: boolean): void => {
  vi.mocked(useDeviceLargerThanLg).mockReturnValue([isLg, vi.fn()]);
};

const setup = () => {
  const store = createStore();
  const onRowClick = vi.fn();
  const view = render(
    <Provider store={store}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: stands in for the row's click handler */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: same */}
      <div onClick={onRowClick}>
        <AttachmentMatchButton page={page} context={context} />
      </div>
    </Provider>,
  );
  return { store, onRowClick, ...view };
};

describe('AttachmentMatchButton', () => {
  beforeEach(() => {
    givenLg(true);
  });

  it('shows a disabled button labelled as checking while loading', () => {
    givenHits({ status: 'loading' });
    setup();

    const button = screen.getByRole('button', {
      name: 'search_result.attachment_search.loading',
    });
    expect(button).toBeDisabled();
    expect(button.textContent).toContain('attach_file');
  });

  it.each<[string, AttachmentHitsState]>([
    ['loaded with no hits', { status: 'loaded', hits: [] }],
    ['unavailable', { status: 'unavailable' }],
  ])('renders nothing when %s', (_label, state) => {
    givenHits(state);
    const { container } = setup();

    expect(screen.queryByRole('button')).toBeNull();
    expect(container.textContent).toBe('');
  });

  it('shows the number of attachments, not hits, with their names as help', () => {
    givenHits({
      status: 'loaded',
      hits: [hit('a'), hit('a'), hit('b')],
    });
    setup();

    const button = screen.getByRole('button');
    expect(button.textContent).toContain(
      'search_result.attachment_search.count_exact',
    );
    expect(button.textContent).toContain('"count":2');
    expect(button.getAttribute('aria-label')).toContain(
      '"countText":"search_result.attachment_search.count_exact {\\"count\\":2}"',
    );
    expect(button.getAttribute('title')).toContain('a.pdf, b.pdf');
    expect(button.getAttribute('aria-label')).toContain('a.pdf, b.pdf');
  });

  it('words the count as "at least" when the per-page limit is reached', () => {
    givenHits({
      status: 'loaded',
      hits: Array.from({ length: ATTACHMENT_HITS_PER_PAGE }, (_, i) =>
        hit(`f${i}`),
      ),
    });
    setup();

    const button = screen.getByRole('button');
    expect(button.textContent).toContain(
      'search_result.attachment_search.count_at_least',
    );
    const label = button.getAttribute('aria-label');
    expect(label).toContain('search_result.attachment_search.count_at_least');
    // the nested translation is JSON-escaped inside the outer one
    expect(label).toContain(`\\"count\\":${ATTACHMENT_HITS_PER_PAGE}`);
  });

  it('on lg and up, asks the preview to open the attachments tab and lets the row select the page', async () => {
    givenHits({ status: 'loaded', hits: [hit('a')] });
    const { store, onRowClick } = setup();

    await userEvent.setup().click(screen.getByRole('button'));

    expect(store.get(attachmentPreviewFocusAtom)).toEqual({
      pageId: PAGE_ID,
      tab: 'attachments',
      pinned: null,
    });
    expect(store.get(attachmentHitsModalAtom)).toBeNull();
    expect(onRowClick).toHaveBeenCalledTimes(1);
  });

  it('below lg, opens the modal for the page', async () => {
    givenLg(false);
    givenHits({ status: 'loaded', hits: [hit('a')] });
    const { store } = setup();

    await userEvent.setup().click(screen.getByRole('button'));

    expect(store.get(attachmentHitsModalAtom)).toEqual({
      page,
      pinned: null,
    });
    expect(store.get(attachmentPreviewFocusAtom)).toBeNull();
  });

  it('shows a retry button on failure that retries without selecting the row', async () => {
    const retry = vi.fn();
    givenHits({ status: 'failed', retry });
    const { store, onRowClick } = setup();

    await userEvent.setup().click(
      screen.getByRole('button', {
        name: 'search_result.attachment_search.retry',
      }),
    );

    expect(retry).toHaveBeenCalledTimes(1);
    expect(onRowClick).not.toHaveBeenCalled();
    expect(store.get(attachmentPreviewFocusAtom)).toBeNull();
    expect(store.get(attachmentHitsModalAtom)).toBeNull();
  });
});
