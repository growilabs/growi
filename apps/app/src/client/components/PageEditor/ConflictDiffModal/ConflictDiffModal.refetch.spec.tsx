import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';

import axios from '~/utils/axios';

import { ConflictDiffModal } from './ConflictDiffModal';

const h = vi.hoisted(() => ({
  remoteRevisionId: 'rev1',
  close: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('react-toastify', () => ({
  toast: { error: h.toastError, success: vi.fn() },
}));
vi.mock('~/states/global', () => ({
  useCurrentUser: () => ({ _id: 'user1', username: 'alice' }),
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
    h.toastError.mockClear();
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

    await waitFor(() =>
      expect(h.toastError).toHaveBeenCalledWith(
        'toaster.fetch_failed',
        expect.anything(),
      ),
    );
    expect(h.close).not.toHaveBeenCalled();
    expect(screen.getByTestId('merge-editor')).toBe(editor);
    expect(editor).toHaveValue('half-merged');
  });

  it('reports a failed first fetch and closes', async () => {
    vi.spyOn(axios, 'get').mockRejectedValue(networkFailure());

    renderModal();

    await waitFor(() => expect(h.close).toHaveBeenCalled());
    expect(h.toastError).toHaveBeenCalledWith(
      'toaster.fetch_failed',
      expect.anything(),
    );
  });
});
