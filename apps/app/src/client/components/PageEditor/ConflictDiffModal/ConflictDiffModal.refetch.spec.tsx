import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';

import axios from '~/utils/axios';

import { ConflictDiffModal } from './ConflictDiffModal';

const h = vi.hoisted(() => ({
  remoteRevisionId: 'rev1',
  close: vi.fn(),
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/states/global', () => ({
  useCurrentUser: () => ({ _id: 'user1', username: 'alice' }),
}));
vi.mock('~/states/ui/editor', () => ({
  useIsEditorWaitingForFirstSync: () => false,
}));
vi.mock('~/states/page', () => {
  const lastUpdateUser = { username: 'bob' };
  return {
    useCurrentPageData: () => ({ _id: 'page1' }),
    useRemoteRevisionId: () => h.remoteRevisionId,
    useRemoteRevisionLastUpdatedAt: () => undefined,
    useRemoteRevisionLastUpdateUser: () => lastUpdateUser,
  };
});
vi.mock('~/states/ui/modal/conflict-diff', () => ({
  useConflictDiffModalStatus: () => ({
    isOpened: true,
    requestRevisionBody: 'mine',
  }),
  useConflictDiffModalActions: () => ({ close: h.close }),
}));
vi.mock('@growi/ui/dist/components', () => ({
  UserPicture: () => null,
  LoadingSpinner: () => null,
}));
vi.mock(
  '@growi/editor/dist/client/components/diff/CodeMirrorEditorDiff',
  () => ({
    CodeMirrorEditorDiff: () => <textarea data-testid="merge-editor" />,
  }),
);
vi.mock('@growi/editor/dist/client/components/diff/MergeViewer', () => ({
  MergeViewer: ({ rightBody }: { rightBody: string }) => (
    <div data-testid="latest-body">{rightBody}</div>
  ),
}));
vi.mock('@growi/editor/dist/client/stores/codemirror-editor', () => ({
  useCodeMirrorEditorIsolated: () => ({}),
}));

const respondWith = (body: string) => ({ data: { revision: { body } } });
const networkFailure = () =>
  Object.assign(new Error('network'), { isAxiosError: true });

const renderModal = () => {
  const cache = new Map();
  const ui = () => (
    <SWRConfig value={{ provider: () => cache }}>
      <ConflictDiffModal />
    </SWRConfig>
  );
  const view = render(ui());
  return {
    receiveUpdate: (revisionId: string) => {
      h.remoteRevisionId = revisionId;
      view.rerender(ui());
    },
  };
};

const startMerging = async () => {
  const editor = await screen.findByTestId('merge-editor');
  fireEvent.change(editor, { target: { value: 'half-merged' } });
  return editor;
};

describe('ConflictDiffModal fetching the latest revision', () => {
  beforeEach(() => {
    h.remoteRevisionId = 'rev1';
    h.close.mockClear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the merge when the page is updated again while open', async () => {
    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce(respondWith('first'))
      .mockResolvedValueOnce(respondWith('second'));
    const { receiveUpdate } = renderModal();
    const editor = await startMerging();

    receiveUpdate('rev2');
    expect(screen.getByTestId('merge-editor')).toBe(editor);

    await waitFor(() =>
      expect(screen.getByTestId('latest-body')).toHaveTextContent('second'),
    );
    expect(screen.getByTestId('merge-editor')).toBe(editor);
    expect(editor).toHaveValue('half-merged');
  });

  it('reports a failed refetch and stays open with the merge', async () => {
    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce(respondWith('first'))
      .mockRejectedValue(networkFailure());
    const { receiveUpdate } = renderModal();
    const editor = await startMerging();

    receiveUpdate('rev2');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'toaster.fetch_failed',
    );
    expect(h.close).not.toHaveBeenCalled();
    expect(screen.getByTestId('merge-editor')).toBe(editor);
    expect(editor).toHaveValue('half-merged');
  });
});
