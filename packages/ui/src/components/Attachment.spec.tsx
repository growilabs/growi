import type { IAttachmentHasId } from '@growi/core';
import { render } from '@testing-library/react';
import { mock } from 'vitest-mock-extended';

import { Attachment } from './Attachment.js';

vi.mock('next/dynamic', () => ({
  default: () => () => null,
}));

vi.mock('next/router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const attachment = mock<IAttachmentHasId>({
  _id: 'attachment-id',
  fileFormat: 'application/pdf',
  originalName: 'report.pdf',
  filePathProxied: '/attachment/attachment-id',
  downloadPathProxied: '/download/attachment-id',
  createdAt: new Date('2026-01-02T03:04:05'),
  creator: undefined,
});

describe('Attachment additionalActions', () => {
  it('renders the additional action before the download and delete buttons', () => {
    const { container, getByTestId } = render(
      <Attachment
        attachment={attachment}
        inUse={false}
        isUserLoggedIn
        additionalActions={<button type="button" data-testid="extra" />}
      />,
    );

    const extra = getByTestId('extra');
    const download = container.querySelector('.attachment-download');
    const remove = container.querySelector('.attachment-delete');
    expect(download).not.toBeNull();
    expect(remove).not.toBeNull();

    const precedes = (a: Node, b: Node) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(precedes(extra, download as Node)).toBe(true);
    expect(precedes(extra, remove as Node)).toBe(true);
    // Same row as the other actions
    expect(extra.closest('.attachment')).toBe(
      (download as Element).closest('.attachment'),
    );
  });

  it('renders the same DOM as before when additionalActions is not given', () => {
    const { container: without } = render(
      <Attachment attachment={attachment} inUse={false} isUserLoggedIn />,
    );
    const { container: withNull } = render(
      <Attachment
        attachment={attachment}
        inUse={false}
        isUserLoggedIn
        additionalActions={null}
      />,
    );

    // picture, name link, type, date, in-use, download, delete
    expect(without.querySelector('.attachment')?.children).toHaveLength(7);
    expect(withNull.innerHTML).toBe(without.innerHTML);
  });
});
