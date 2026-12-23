import { render, screen } from '@testing-library/react';

import type { IAttachmentHit } from '../../../interfaces/attachment-search';
import type { AttachmentMatch } from '../../interfaces';
import { AttachmentHitItem } from './AttachmentHitItem';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));

const PDF = 'application/pdf';

const matchOf = (overrides: Partial<IAttachmentHit> = {}): AttachmentMatch => {
  const best: IAttachmentHit = {
    attachmentId: 'att1',
    pageId: 'page1',
    fileName: 'stored-name',
    originalName: 'design review.pdf',
    fileFormat: PDF,
    fileSize: 2048,
    snippets: [
      { text: 'see the ', highlighted: false },
      { text: 'budget', highlighted: true },
    ],
    pageNumber: 3,
    label: '3',
    ...overrides,
  };
  return { attachmentId: best.attachmentId, pageId: best.pageId, best };
};

describe('AttachmentHitItem', () => {
  it('shows the format icon, name, location and size', () => {
    const { container } = render(<AttachmentHitItem match={matchOf()} />);

    expect(
      container.querySelector('.material-symbols-outlined'),
    ).toHaveTextContent('picture_as_pdf');
    expect(screen.getByText('design review')).toBeInTheDocument();
    expect(screen.getByText('.pdf')).toBeInTheDocument();
    expect(
      screen.getByText(/search_result\.attachment_search\.location\.page/),
    ).toHaveTextContent('"pageNumber":"3"');
    expect(screen.getByText('2.05 kB')).toBeInTheDocument();
  });

  it('omits the location when the format has none', () => {
    render(
      <AttachmentHitItem
        match={matchOf({ fileFormat: 'text/plain', label: null })}
      />,
    );

    expect(
      screen.queryByText(/search_result\.attachment_search\.location/),
    ).toBeNull();
  });

  it('opens the attachment in a new tab', () => {
    render(<AttachmentHitItem match={matchOf()} />);

    const link = screen.getByRole('link', {
      name: 'search_result.attachment_search.open',
    });
    expect(link).toHaveAttribute('href', '/attachment/att1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('shows the snippet with the matched part highlighted', () => {
    const { container } = render(<AttachmentHitItem match={matchOf()} />);

    expect(container.querySelector('mark')).toHaveTextContent('budget');
    expect(container).toHaveTextContent('see the budget');
    expect(
      screen.queryByText('search_result.attachment_search.filename_only_match'),
    ).toBeNull();
  });

  it('says only the file name matched when there is no snippet', () => {
    const { container } = render(
      <AttachmentHitItem match={matchOf({ snippets: [] })} />,
    );

    expect(
      screen.getByText('search_result.attachment_search.filename_only_match'),
    ).toBeInTheDocument();
    expect(container.querySelector('mark')).toBeNull();
  });
});
