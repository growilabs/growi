// @vitest-environment happy-dom

import { render, screen, within } from '@testing-library/react';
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
  AttachmentMatch,
} from '../../interfaces';
import {
  type AttachmentPreviewFocus,
  attachmentPreviewFocusAtom,
} from '../../states/attachment-preview-focus';
import { AttachmentPreviewTabs } from './AttachmentPreviewTabs';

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
const OTHER_PAGE_ID = 'page-2';
const page = mock<IPageWithSearchMeta>({ data: { _id: PAGE_ID } });
const context: AttachmentHitsContext = {
  query: 'report',
  groupOf: new Map([[PAGE_ID, [PAGE_ID]]]),
};

const BODY_TAB = 'search_result.attachment_search.body_tab';
const ATTACHMENTS_TAB =
  /search_result\.attachment_search\.(tab_title|loading|tab_failed)/;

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

const pinnedMatch = (attachmentId: string): AttachmentMatch => {
  const best = hit(attachmentId);
  return { attachmentId, pageId: PAGE_ID, best };
};

const givenHits = (state: AttachmentHitsState): void => {
  vi.mocked(useAttachmentHits).mockReturnValue(state);
};

const setup = (
  options: {
    defaultTab?: 'body' | 'attachments';
    focus?: AttachmentPreviewFocus | null;
  } = {},
) => {
  const store = createStore();
  store.set(attachmentPreviewFocusAtom, options.focus ?? null);
  const view = render(
    <Provider store={store}>
      <AttachmentPreviewTabs
        page={page}
        body={<div data-testid="body">page body</div>}
        context={context}
        defaultTab={options.defaultTab ?? 'body'}
      />
    </Provider>,
  );
  return { store, ...view };
};

const bodyTab = () => screen.getByRole('tab', { name: BODY_TAB });
const attachmentsTab = () => screen.getByRole('tab', { name: ATTACHMENTS_TAB });
const listedNames = (): string[] =>
  screen.getAllByRole('listitem').map(
    (item) =>
      within(item)
        .getByTitle(/\.pdf$/)
        .getAttribute('title') ?? '',
  );

const expectBodyShown = (): void => {
  expect(bodyTab()).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByTestId('body')).toBeVisible();
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
};

describe('AttachmentPreviewTabs', () => {
  describe('the attachments tab per state', () => {
    it('shows the count when hits are loaded', () => {
      givenHits({ status: 'loaded', hits: [hit('a'), hit('b')] });
      setup();

      expect(attachmentsTab()).toHaveTextContent(
        'search_result.attachment_search.tab_title',
      );
      expect(
        within(attachmentsTab()).getByText(
          'search_result.attachment_search.count_exact {"count":2}',
        ),
      ).toHaveClass('badge');
    });

    it('shows the "at least" count when the hits reached the per-page limit', () => {
      givenHits({
        status: 'loaded',
        hits: Array.from({ length: ATTACHMENT_HITS_PER_PAGE }, () => hit('a')),
      });
      setup();

      expect(
        within(attachmentsTab()).getByText(
          /^search_result\.attachment_search\.count_at_least /,
        ),
      ).toHaveClass('badge');
    });

    it('shows a zero-count tab that cannot be selected when there are no hits', async () => {
      givenHits({ status: 'loaded', hits: [] });
      const { store } = setup();

      const tab = attachmentsTab();
      expect(tab).toHaveAttribute('aria-disabled', 'true');
      expect(tab).toHaveClass('disabled');
      expect(
        within(tab).getByText(
          'search_result.attachment_search.count_exact {"count":0}',
        ),
      ).toHaveClass('badge');

      await userEvent.click(tab);

      expect(tab).toHaveAttribute('aria-selected', 'false');
      expect(store.get(attachmentPreviewFocusAtom)).toBeNull();
      expectBodyShown();
    });

    it('shows no attachments tab when hits are unavailable and nothing is pinned', () => {
      givenHits({ status: 'unavailable' });
      setup();

      expect(screen.getAllByRole('tab')).toEqual([bodyTab()]);
    });

    it('counts the pinned attachment even when the fetched hits are empty', () => {
      givenHits({ status: 'unavailable' });
      setup({
        focus: { pageId: PAGE_ID, tab: 'body', pinned: pinnedMatch('p') },
      });

      expect(attachmentsTab()).toHaveTextContent(
        'search_result.attachment_search.count_exact {"count":1}',
      );
    });

    it('shows a loading tab that cannot be selected', async () => {
      givenHits({ status: 'loading' });
      const { store } = setup();

      const tab = attachmentsTab();
      expect(tab).toHaveAttribute('aria-disabled', 'true');

      await userEvent.click(tab);

      expect(tab).toHaveAttribute('aria-selected', 'false');
      expect(store.get(attachmentPreviewFocusAtom)).toBeNull();
      expectBodyShown();
    });

    it('marks the tab as failed and offers the reason and a retry when opened', async () => {
      const retry = vi.fn();
      givenHits({ status: 'failed', retry });
      setup();

      const tab = attachmentsTab();
      expect(tab).toHaveAccessibleName(
        'search_result.attachment_search.tab_failed',
      );
      expect(tab).toHaveTextContent('warning');

      await userEvent.click(tab);

      expect(
        screen.getByText('search_result.attachment_search.failed_reason'),
      ).toBeInTheDocument();
      await userEvent.click(
        screen.getByRole('button', {
          name: 'search_result.attachment_search.retry',
        }),
      );
      expect(retry).toHaveBeenCalledTimes(1);
    });
  });

  describe('which tab is open', () => {
    it('opens the default tab without an atom', () => {
      givenHits({ status: 'loaded', hits: [hit('a')] });
      setup({ defaultTab: 'attachments' });

      expect(attachmentsTab()).toHaveAttribute('aria-selected', 'true');
      expect(listedNames()).toEqual(['a.pdf']);
    });

    it("ignores another page's request and opens the default tab", () => {
      givenHits({ status: 'loaded', hits: [hit('a')] });
      setup({
        defaultTab: 'body',
        focus: {
          pageId: OTHER_PAGE_ID,
          tab: 'attachments',
          pinned: pinnedMatch('other'),
        },
      });

      expectBodyShown();
      expect(attachmentsTab()).toHaveTextContent(
        'search_result.attachment_search.count_exact {"count":1}',
      );
    });

    it("opens the tab this page's request names", () => {
      givenHits({ status: 'loaded', hits: [hit('a')] });
      setup({
        defaultTab: 'body',
        focus: { pageId: PAGE_ID, tab: 'attachments', pinned: null },
      });

      expect(attachmentsTab()).toHaveAttribute('aria-selected', 'true');
    });

    it('shows the body when the requested attachments tab has no matches', () => {
      givenHits({ status: 'loaded', hits: [] });
      setup({
        defaultTab: 'attachments',
        focus: { pageId: PAGE_ID, tab: 'attachments', pinned: null },
      });

      expect(attachmentsTab()).toHaveAttribute('aria-selected', 'false');
      expectBodyShown();
    });

    it('opens a requested loading tab with the pinned attachment above the loading content', () => {
      givenHits({ status: 'loading' });
      setup({
        focus: {
          pageId: PAGE_ID,
          tab: 'attachments',
          pinned: pinnedMatch('p'),
        },
      });

      expect(attachmentsTab()).toHaveAttribute('aria-selected', 'true');
      expect(listedNames()).toEqual(['p.pdf']);
      expect(
        screen.getByText('search_result.attachment_search.loading'),
      ).toBeInTheDocument();
    });

    it('keeps the pinned attachment when switching tabs on the same page', async () => {
      const pinned = pinnedMatch('p');
      givenHits({ status: 'loaded', hits: [hit('a')] });
      const { store } = setup({
        focus: { pageId: PAGE_ID, tab: 'attachments', pinned },
      });

      await userEvent.click(bodyTab());
      expect(store.get(attachmentPreviewFocusAtom)).toEqual({
        pageId: PAGE_ID,
        tab: 'body',
        pinned,
      });

      await userEvent.click(attachmentsTab());
      expect(store.get(attachmentPreviewFocusAtom)).toEqual({
        pageId: PAGE_ID,
        tab: 'attachments',
        pinned,
      });
      expect(listedNames()).toEqual(['p.pdf', 'a.pdf']);
    });

    it("drops another page's pinned attachment when a tab is chosen", async () => {
      givenHits({ status: 'loaded', hits: [hit('a')] });
      const { store } = setup({
        focus: {
          pageId: OTHER_PAGE_ID,
          tab: 'body',
          pinned: pinnedMatch('other'),
        },
      });

      await userEvent.click(attachmentsTab());

      expect(store.get(attachmentPreviewFocusAtom)).toEqual({
        pageId: PAGE_ID,
        tab: 'attachments',
        pinned: null,
      });
    });
  });

  describe('the body while the attachments tab is open', () => {
    it('keeps the same body element and hides it with visibility, not display', async () => {
      givenHits({ status: 'loaded', hits: [hit('a')] });
      setup();

      const body = screen.getByTestId('body');
      expect(body).toBeVisible();

      await userEvent.click(attachmentsTab());

      expect(screen.getByTestId('body')).toBe(body);
      expect(body).not.toBeVisible();
      const hider = body.parentElement;
      expect(hider?.style.visibility).toBe('hidden');
      for (
        let el: HTMLElement | null = body;
        el != null;
        el = el.parentElement
      ) {
        expect(el.style.display).not.toBe('none');
        expect(el).not.toHaveClass('d-none');
        expect(el).not.toHaveClass('tab-pane');
      }

      await userEvent.click(bodyTab());

      expect(screen.getByTestId('body')).toBe(body);
      expect(body).toBeVisible();
    });
  });
});
