import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConflictDiffModal } from './ConflictDiffModal';

const h = vi.hoisted(() => {
  const mutate = vi.fn();
  return {
    close: vi.fn(),
    mutate,
    // Reassigned per test to drive the body-fetch result.
    revision: {
      data: undefined as unknown,
      error: undefined as unknown,
      mutate,
    },
  };
});

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/states/global', () => ({
  useCurrentUser: () => ({ _id: 'user1', name: 'Alice' }),
}));
vi.mock('~/states/page', () => ({
  useCurrentPageData: () => ({ _id: 'page1' }),
  useRemoteRevisionId: () => 'rev1',
  useRemoteRevisionLastUpdatedAt: () => undefined,
  useRemoteRevisionLastUpdateUser: () => undefined,
}));
vi.mock('~/states/ui/modal/conflict-diff', () => ({
  useConflictDiffModalStatus: () => ({ isOpened: true }),
  useConflictDiffModalActions: () => ({ close: h.close }),
}));
vi.mock('~/states/ui/editor', () => ({
  useIsEditorWaitingForFirstSync: () => false,
}));
vi.mock('~/stores/page', () => ({
  useSWRxPageRevision: () => h.revision,
}));
// The diff editor is only rendered once the body is ready; stub it so this
// container test does not pull CodeMirror into the unit environment.
vi.mock(
  '@growi/editor/dist/client/components/diff/CodeMirrorEditorDiff',
  () => ({
    CodeMirrorEditorDiff: () => null,
  }),
);
vi.mock('@growi/editor/dist/client/components/diff/MergeViewer', () => ({
  MergeViewer: () => null,
}));
vi.mock('@growi/editor/dist/client/stores/codemirror-editor', () => ({
  useCodeMirrorEditorIsolated: () => ({}),
}));

describe('ConflictDiffModal (container)', () => {
  afterEach(() => {
    vi.clearAllMocks();
    h.revision = { data: undefined, error: undefined, mutate: h.mutate };
  });

  it('stays open and offers a retry when the body fetch fails', () => {
    const error = new Error('fetch failed');
    h.revision = { data: undefined, error, mutate: h.mutate };

    const { baseElement } = render(<ConflictDiffModal />);

    expect(baseElement).toHaveTextContent('toaster.fetch_failed');
    expect(h.close).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(h.mutate).toHaveBeenCalledWith();
  });

  it('does not close or clear while the body fetch is still in flight', async () => {
    h.revision = { data: undefined, error: undefined, mutate: h.mutate };

    render(<ConflictDiffModal />);

    await Promise.resolve();
    expect(h.close).not.toHaveBeenCalled();
    expect(h.mutate).not.toHaveBeenCalled();
  });
});
