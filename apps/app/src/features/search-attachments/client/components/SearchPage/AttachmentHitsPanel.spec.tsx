// @vitest-environment happy-dom

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { IAttachmentHit } from '../../../interfaces/attachment-search';
import type { AttachmentMatch } from '../../interfaces';
import { AttachmentHitsPanel } from './AttachmentHitsPanel';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));

const PAGE_ID = 'page-1';

const hit = (
  attachmentId: string,
  overrides: Partial<IAttachmentHit> = {},
): IAttachmentHit => ({
  attachmentId,
  pageId: PAGE_ID,
  fileName: `${attachmentId}-stored`,
  originalName: `${attachmentId}.pdf`,
  fileFormat: 'text/plain',
  fileSize: 100,
  snippets: [{ text: `${attachmentId} snippet`, highlighted: true }],
  pageNumber: null,
  label: null,
  ...overrides,
});

const matchOf = (best: IAttachmentHit): AttachmentMatch => ({
  attachmentId: best.attachmentId,
  pageId: best.pageId,
  best,
});

const listedNames = (): string[] =>
  screen.getAllByRole('listitem').map(
    (item) =>
      within(item)
        .getByTitle(/\.pdf$/)
        .getAttribute('title') ?? '',
  );

describe('AttachmentHitsPanel', () => {
  it('lists one item per attachment in server order', () => {
    render(
      <AttachmentHitsPanel
        state={{
          status: 'loaded',
          hits: [hit('b'), hit('a'), hit('b', { label: '2' }), hit('c')],
        }}
        pinned={null}
      />,
    );

    expect(listedNames()).toEqual(['b.pdf', 'a.pdf', 'c.pdf']);
  });

  it('puts the pinned attachment first, then the rest in server order', () => {
    render(
      <AttachmentHitsPanel
        state={{ status: 'loaded', hits: [hit('a'), hit('b')] }}
        pinned={matchOf(hit('pinned'))}
      />,
    );

    expect(listedNames()).toEqual(['pinned.pdf', 'a.pdf', 'b.pdf']);
  });

  it('shows a pinned attachment that is also fetched once, at the top, as fetched', () => {
    render(
      <AttachmentHitsPanel
        state={{
          status: 'loaded',
          hits: [
            hit('a'),
            hit('b', { snippets: [{ text: 'fetched', highlighted: true }] }),
          ],
        }}
        pinned={matchOf(
          hit('b', { snippets: [{ text: 'stale', highlighted: true }] }),
        )}
      />,
    );

    expect(listedNames()).toEqual(['b.pdf', 'a.pdf']);
    expect(screen.getByText('fetched')).toBeInTheDocument();
    expect(screen.queryByText('stale')).toBeNull();
  });

  it('shows the pinned attachment above the loading indicator while loading', () => {
    render(
      <AttachmentHitsPanel
        state={{ status: 'loading' }}
        pinned={matchOf(hit('pinned'))}
      />,
    );

    expect(listedNames()).toEqual(['pinned.pdf']);
    const loading = screen.getByText('search_result.attachment_search.loading');
    expect(
      screen.getByRole('listitem').compareDocumentPosition(loading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows the reason and a retry that refetches when the fetch failed', async () => {
    const retry = vi.fn();
    render(
      <AttachmentHitsPanel
        state={{ status: 'failed', retry }}
        pinned={matchOf(hit('pinned'))}
      />,
    );

    expect(listedNames()).toEqual(['pinned.pdf']);
    expect(
      screen.getByText('search_result.attachment_search.failed_reason'),
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', {
        name: /search_result\.attachment_search\.retry/,
      }),
    );
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('shows the pinned attachment when hits are unavailable', () => {
    render(
      <AttachmentHitsPanel
        state={{ status: 'unavailable' }}
        pinned={matchOf(hit('pinned'))}
      />,
    );

    expect(listedNames()).toEqual(['pinned.pdf']);
  });

  it('renders a snippet containing markup as text, not as elements', () => {
    const { container } = render(
      <AttachmentHitsPanel
        state={{
          status: 'loaded',
          hits: [
            hit('a', {
              snippets: [
                { text: '<script>alert(1)</script>', highlighted: true },
              ],
            }),
          ],
        }}
        pinned={null}
      />,
    );

    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByText('<script>alert(1)</script>')).toBeInTheDocument();
  });
});
