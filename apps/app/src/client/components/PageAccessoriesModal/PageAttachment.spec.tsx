// @vitest-environment happy-dom

import type { IAttachmentHasId } from '@growi/core';
import { render, screen } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { mock } from 'vitest-mock-extended';

import { isAttachmentFullTextSearchEnabledAtom } from '~/states/server-configurations';

import PageAttachment from './PageAttachment';

const mocks = vi.hoisted(() => ({
  isGuestUser: false,
  isReadOnlyUser: false,
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/states/context', () => ({
  useIsGuestUser: () => mocks.isGuestUser,
  useIsReadOnlyUser: () => mocks.isReadOnlyUser,
}));
vi.mock('~/states/page', () => ({
  useCurrentPageId: () => 'page-1',
  useCurrentPageData: () => ({ revision: { body: 'body' } }),
}));
vi.mock('~/states/ui/modal/delete-attachment', () => ({
  useDeleteAttachmentModalActions: () => ({ open: vi.fn() }),
}));
vi.mock('~/stores/attachment', () => ({
  useSWRxAttachments: () => ({
    data: {
      attachments: [
        mock<IAttachmentHasId>({
          _id: 'a1',
          originalName: 'one.pdf',
          fileFormat: 'application/pdf',
          filePathProxied: '/attachment/x',
          downloadPathProxied: '/download/x',
          createdAt: new Date('2026-01-01T00:00:00Z'),
        }),
        mock<IAttachmentHasId>({
          _id: 'a2',
          originalName: 'two.pdf',
          fileFormat: 'application/pdf',
          filePathProxied: '/attachment/x',
          downloadPathProxied: '/download/x',
          createdAt: new Date('2026-01-01T00:00:00Z'),
        }),
      ],
      totalAttachments: 2,
      limit: 10,
    },
    remove: vi.fn(),
  }),
}));
vi.mock('~/features/search-attachments/client', () => ({
  ReextractButton: (props: { attachmentId: string }) => (
    <button type="button">reextract {props.attachmentId}</button>
  ),
}));

const renderPageAttachment = (featureEnabled: boolean) => {
  const store = createStore();
  store.set(isAttachmentFullTextSearchEnabledAtom, featureEnabled);
  return render(
    <Provider store={store}>
      <PageAttachment />
    </Provider>,
  );
};

const reextractButtons = () =>
  screen.queryAllByRole('button', { name: /^reextract / });

describe('PageAttachment re-extract button', () => {
  beforeEach(() => {
    mocks.isGuestUser = false;
    mocks.isReadOnlyUser = false;
  });

  it('shows the button on every row for a regular user when the feature is enabled', () => {
    renderPageAttachment(true);

    expect(reextractButtons().map((b) => b.textContent)).toEqual([
      'reextract a1',
      'reextract a2',
    ]);
  });

  it('hides the button when the feature is disabled', () => {
    renderPageAttachment(false);

    expect(reextractButtons()).toHaveLength(0);
  });

  it('hides the button for a guest', () => {
    mocks.isGuestUser = true;
    renderPageAttachment(true);

    expect(reextractButtons()).toHaveLength(0);
  });

  it('hides the button for a read-only user', () => {
    mocks.isReadOnlyUser = true;
    renderPageAttachment(true);

    expect(reextractButtons()).toHaveLength(0);
  });
});
