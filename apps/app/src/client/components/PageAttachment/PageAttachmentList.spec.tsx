// @vitest-environment happy-dom

import type { IAttachmentHasId } from '@growi/core';
import { render, screen, within } from '@testing-library/react';
import { mock } from 'vitest-mock-extended';

import { PageAttachmentList } from './PageAttachmentList';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@growi/ui/dist/components', () => ({
  Attachment: (props: {
    attachment: { _id: string; originalName: string };
    additionalActions?: React.ReactNode;
  }) => (
    <li data-testid="row">
      {props.attachment.originalName}
      {props.additionalActions}
    </li>
  ),
}));

const attachments = [
  mock<IAttachmentHasId>({ _id: 'a1', originalName: 'one.pdf' }),
  mock<IAttachmentHasId>({ _id: 'a2', originalName: 'two.pdf' }),
];

describe('PageAttachmentList', () => {
  it('renders what renderAdditionalActions returns in each row', () => {
    render(
      <PageAttachmentList
        attachments={attachments}
        inUse={{}}
        onAttachmentDeleteClicked={vi.fn()}
        renderAdditionalActions={(attachment) => (
          <button type="button">action {attachment._id}</button>
        )}
      />,
    );

    const rows = screen.getAllByTestId('row');
    expect(
      within(rows[0]).getByRole('button', { name: 'action a1' }),
    ).toBeTruthy();
    expect(
      within(rows[1]).getByRole('button', { name: 'action a2' }),
    ).toBeTruthy();
  });

  it('renders no extra actions when the prop is omitted', () => {
    render(
      <PageAttachmentList
        attachments={attachments}
        inUse={{}}
        onAttachmentDeleteClicked={vi.fn()}
      />,
    );

    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
