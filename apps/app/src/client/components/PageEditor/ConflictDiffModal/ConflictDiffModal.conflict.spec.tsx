import type { IPagePopulatedToShowRevision, IUserHasId } from '@growi/core';
import { globalEventTarget } from '@growi/core/dist/utils';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import { useDrawioModalLauncherForView } from '~/client/services/side-effects/drawio-modal-launcher-for-view';
import { useHandsontableModalLauncherForView } from '~/client/services/side-effects/handsontable-modal-launcher-for-view';
import {
  currentPageDataAtom,
  currentPageEntityIdAtom,
  remoteRevisionIdAtom,
} from '~/states/page/internal-atoms';
import { EditorMode, useSetSyncedPageId } from '~/states/ui/editor';
import { editorModeAtom } from '~/states/ui/editor/editor-mode';

import { useConflictResolver } from '../conflict';
import type { Save } from '../PageEditor';
import { ConflictDiffModal } from './ConflictDiffModal';

const h = vi.hoisted(() => ({
  apiv3Put: vi.fn(),
  apiv3Get: vi.fn(),
  // Saves what the user made in the drawio / table editor
  submitEdit: null as null | (() => Promise<void>),
  openAlert: null as null | (() => void),
  mergeDoc: '',
}));

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Put: h.apiv3Put,
  apiv3Get: h.apiv3Get,
  apiv3Post: vi.fn(),
}));
vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('react-toastify', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock('~/states/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/states/context')>()),
  useIsGuestUser: () => false,
  useIsReadOnlyUser: () => false,
}));
vi.mock('~/states/global', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/states/global')>()),
  useCurrentUser: () => ({ _id: 'user1', username: 'alice' }),
}));
vi.mock('~/states/ui/modal/drawio', () => ({
  useDrawioModalActions: () => ({
    open: (_: string, save: (mx: string) => Promise<void>) => {
      h.submitEdit = () => save('');
    },
  }),
}));
vi.mock('~/states/ui/modal/handsontable', () => ({
  useHandsontableModalActions: () => ({
    open: (_: unknown, __: boolean, save: (table: null) => Promise<void>) => {
      h.submitEdit = () => save(null);
    },
  }),
}));
vi.mock('~/states/ui/modal/page-status-alert', () => ({
  usePageStatusAlertActions: () => ({
    open: ({ onResolveConflict }: { onResolveConflict: () => void }) => {
      h.openAlert = onResolveConflict;
    },
    close: vi.fn(),
  }),
}));
vi.mock('~/client/services/page-operation', () => ({
  useUpdateStateAfterSave: () => undefined,
}));
vi.mock('~/client/components/Page/markdown-drawio-util-for-view', () => ({
  replaceDrawioInMarkdown: () => 'my edit',
}));
vi.mock('~/client/components/Page/markdown-table-util-for-view', () => ({
  getMarkdownTableFromLine: () => null,
  replaceMarkdownTableInMarkdown: () => 'my edit',
}));
vi.mock('@growi/ui/dist/components', () => ({
  UserPicture: () => null,
  LoadingSpinner: () => null,
}));
vi.mock(
  '@growi/editor/dist/client/components/diff/CodeMirrorEditorDiff',
  () => ({ CodeMirrorEditorDiff: () => null }),
);
vi.mock('@growi/editor/dist/client/components/diff/MergeViewer', () => ({
  MergeViewer: (props: { leftBody: string; rightBody: string }) => (
    <>
      <div data-testid="mine-body">{props.leftBody}</div>
      <div data-testid="latest-body">{props.rightBody}</div>
    </>
  ),
}));
vi.mock('@growi/editor/dist/client/stores/codemirror-editor', () => ({
  useCodeMirrorEditorIsolated: () => ({
    data: {
      getDocString: () => h.mergeDoc,
      initDoc: (doc: string) => {
        h.mergeDoc = doc;
      },
    },
  }),
}));

const user = { username: 'bob' };
const conflictError = (revisionId: string) => [
  {
    code: 'conflict',
    args: {
      returnLatestRevision: { revisionId, createdAt: new Date(), user },
    },
  },
];
const conflictData = (revisionId: string) => ({
  remoteRevisionId: revisionId,
  remoteRevisionLastUpdateUser: mock<IUserHasId>({ username: 'bob' }),
  remoteRevisionLastUpdatedAt: new Date(),
});
const revision = (id: string) =>
  Promise.resolve({ data: { revision: { body: `body of ${id}` } } });
// apiv3 rejects with an empty array when there is no error list
const fetchFailure = () => Promise.reject([]);

const createServer = (latestId: string) => {
  const server = {
    latestId,
    accepts: (revisionId: unknown) => revisionId === server.latestId,
  };
  h.apiv3Put.mockImplementation(async (_, params) => {
    if (!server.accepts(params.revisionId)) {
      throw conflictError(server.latestId);
    }
    return { data: {} };
  });
  return server;
};
const fetchRevision = (responses: Record<string, () => Promise<unknown>>) => {
  h.apiv3Get.mockImplementation((path: string) =>
    responses[path.replace('/revisions/', '')](),
  );
};

const renderWithModal = (Screen: () => null) => {
  const store = createStore();
  store.set(currentPageEntityIdAtom, 'page1');
  store.set(
    currentPageDataAtom,
    mock<IPagePopulatedToShowRevision>({
      _id: 'page1',
      revision: { _id: 'rev1', body: 'body of rev1' },
    }),
  );
  const cache = new Map();
  render(
    <Provider store={store}>
      <SWRConfig value={{ provider: () => cache, shouldRetryOnError: false }}>
        <Screen />
        <ConflictDiffModal />
      </SWRConfig>
    </Provider>,
  );
  return store;
};

const resolveButton = () =>
  screen.getByRole('button', {
    name: 'modal_resolve_conflict.resolve_and_save',
  });
const retryButton = () => screen.findByRole('button', { name: 'Retry' });
const selectLatest = () => {
  const [, theirs] = screen.getAllByRole('button', {
    name: /modal_resolve_conflict.select_revision/,
  });
  fireEvent.click(theirs);
};
const clickResolve = () =>
  act(async () => {
    fireEvent.click(resolveButton());
  });
const latestBody = () => screen.getByTestId('latest-body');
const confirmButtonName = 'modal_resolve_conflict.latest_version_checked';
const confirmLatest = () => {
  fireEvent.click(screen.getByRole('button', { name: confirmButtonName }));
};

beforeEach(() => {
  // the screen is decided by the hash
  window.history.replaceState(null, '', '/');
  h.apiv3Put.mockReset();
  h.apiv3Get.mockReset();
  h.submitEdit = null;
  h.openAlert = null;
  h.mergeDoc = '';
});

const DrawioView = () => {
  useDrawioModalLauncherForView();
  return null;
};
const TableView = () => {
  useHandsontableModalLauncherForView();
  return null;
};

describe.each([
  {
    editorName: 'diagram',
    Screen: DrawioView,
    event: 'launchDrawioModal',
  },
  {
    editorName: 'table',
    Screen: TableView,
    event: 'launchHandsonTableModal',
  },
])('resolving a conflict from a $editorName edit on the view screen', ({
  Screen,
  event,
}) => {
  const saveEdit = async () => {
    act(() => {
      globalEventTarget.dispatchEvent(
        new CustomEvent(event, { detail: { bol: 0, eol: 0 } }),
      );
    });
    await act(async () => {
      await h.submitEdit?.();
    });
  };
  const sentRevisionIds = () =>
    h.apiv3Put.mock.calls.map(([, params]) => params.revisionId);

  it.each([
    { state: 'has failed', response: fetchFailure },
    { state: 'is in flight', response: () => new Promise(() => {}) },
  ])('cannot save while the fetch of a newer version $state', async ({
    response,
  }) => {
    h.apiv3Put
      .mockRejectedValueOnce(conflictError('rev2'))
      .mockRejectedValueOnce(conflictError('rev3'));
    fetchRevision({ rev2: () => revision('rev2'), rev3: response });
    renderWithModal(Screen);

    await saveEdit();
    await waitFor(() => expect(latestBody()).toHaveTextContent('rev2'));
    selectLatest();
    await clickResolve();
    await waitFor(() => expect(h.apiv3Get).toHaveBeenCalledTimes(2));

    expect(resolveButton()).toBeDisabled();
    await clickResolve();
    expect(sentRevisionIds()).toEqual(['rev1', 'rev2']);
  });

  it('is refused when a version displayed later was not reported by a conflict', async () => {
    const server = createServer('rev2');
    fetchRevision({
      rev2: () => revision('rev2'),
      rev3: () => revision('rev3'),
    });
    const store = renderWithModal(Screen);

    await saveEdit();
    await waitFor(() => expect(latestBody()).toHaveTextContent('rev2'));
    selectLatest();
    // another user saves while the modal is open
    server.latestId = 'rev3';
    act(() => {
      store.set(remoteRevisionIdAtom, 'rev3');
    });
    await waitFor(() => expect(latestBody()).toHaveTextContent('rev3'));
    expect(resolveButton()).toBeDisabled();
    expect(h.mergeDoc).toBe(`body of rev2`);
    confirmLatest();
    await clickResolve();

    expect(sentRevisionIds()).toEqual(['rev1', 'rev2']);
    await expect(h.apiv3Put.mock.results[1].value).rejects.toBeDefined();
    expect(resolveButton()).toBeEnabled();
  });

  it('shows and saves a version that has no author', async () => {
    const [error] = conflictError('rev2');
    h.apiv3Put
      .mockRejectedValueOnce([
        {
          ...error,
          args: {
            returnLatestRevision: {
              ...error.args.returnLatestRevision,
              user: undefined,
            },
          },
        },
      ])
      .mockResolvedValue({ data: {} });
    fetchRevision({ rev2: () => revision('rev2') });
    renderWithModal(Screen);

    await saveEdit();
    await waitFor(() => expect(latestBody()).toHaveTextContent('rev2'));
    selectLatest();
    await clickResolve();

    expect(sentRevisionIds()).toEqual(['rev1', 'rev2']);
  });

  it('saves against the newer version once a retry has shown it', async () => {
    h.apiv3Put
      .mockRejectedValueOnce(conflictError('rev2'))
      .mockRejectedValueOnce(conflictError('rev3'))
      .mockResolvedValue({ data: {} });
    const rev3 = vi
      .fn()
      .mockImplementationOnce(fetchFailure)
      .mockImplementation(() => revision('rev3'));
    fetchRevision({ rev2: () => revision('rev2'), rev3 });
    renderWithModal(Screen);

    await saveEdit();
    await waitFor(() => expect(latestBody()).toHaveTextContent('rev2'));
    selectLatest();
    await clickResolve();
    fireEvent.click(await retryButton());
    await waitFor(() => expect(latestBody()).toHaveTextContent('rev3'));
    expect(resolveButton()).toBeDisabled();
    expect(h.mergeDoc).toBe(`body of rev2`);
    confirmLatest();
    await clickResolve();

    expect(sentRevisionIds()).toEqual(['rev1', 'rev2', 'rev3']);
    expect(h.apiv3Put.mock.calls[2][1].body).toBe('body of rev2');
  });

  it('does not show a version of the page left behind', async () => {
    createServer('rev2');
    const rev2 = vi
      .fn()
      .mockImplementationOnce(() => revision('rev2'))
      .mockImplementation(() => new Promise(() => {}));
    fetchRevision({ rev2 });
    const store = renderWithModal(Screen);
    await saveEdit();
    await waitFor(() => expect(latestBody()).toHaveTextContent('rev2'));

    act(() => {
      store.set(
        currentPageDataAtom,
        mock<IPagePopulatedToShowRevision>({
          _id: 'page2',
          revision: { _id: 'rev1', body: 'body of rev1' },
        }),
      );
    });

    expect(screen.queryByTestId('latest-body')).not.toBeInTheDocument();
  });

  it('keeps the edit when the first fetch fails', async () => {
    h.apiv3Put.mockRejectedValueOnce(conflictError('rev2'));
    const rev2 = vi
      .fn()
      .mockImplementationOnce(fetchFailure)
      .mockImplementation(() => revision('rev2'));
    fetchRevision({ rev2 });
    renderWithModal(Screen);

    await saveEdit();
    fireEvent.click(await retryButton());

    await waitFor(() => expect(latestBody()).toHaveTextContent('rev2'));
    expect(screen.getByTestId('mine-body')).toHaveTextContent('my edit');
  });

  it('can fetch again after being closed on a failed fetch', async () => {
    h.apiv3Put.mockRejectedValue(conflictError('rev2'));
    const rev2 = vi
      .fn()
      .mockImplementationOnce(fetchFailure)
      .mockImplementation(() => revision('rev2'));
    fetchRevision({ rev2 });
    renderWithModal(Screen);

    await saveEdit();
    await retryButton();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await saveEdit();

    await waitFor(() => expect(latestBody()).toHaveTextContent('rev2'));
  });
});

describe('resolving a conflict on the editor screen', () => {
  const save = vi.fn<Save>();
  let receiveConflict: (revisionId: string) => void;
  let setSyncedPageId: ReturnType<typeof useSetSyncedPageId>;
  const EditorScreen = () => {
    const resolveConflict = useConflictResolver();
    setSyncedPageId = useSetSyncedPageId();
    receiveConflict = (revisionId) =>
      resolveConflict(conflictData(revisionId), 'my edit', save);
    return null;
  };

  const openModal = async () => {
    const store = renderWithModal(EditorScreen);
    act(() => {
      receiveConflict('rev2');
    });
    act(() => {
      h.openAlert?.();
    });
    await waitFor(() => expect(latestBody()).toHaveTextContent('rev2'));
    selectLatest();
    return store;
  };

  beforeEach(() => {
    save.mockReset();
  });

  it('cannot save until the editor, which takes the result, has synced', async () => {
    fetchRevision({ rev2: () => revision('rev2') });
    const store = await openModal();
    expect(resolveButton()).toBeEnabled();

    act(() => store.set(editorModeAtom, EditorMode.Editor));
    await clickResolve();
    expect(resolveButton()).toBeDisabled();
    expect(save).not.toHaveBeenCalled();

    act(() => setSyncedPageId('page1'));
    await clickResolve();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('cannot save while a newer version is not on screen', async () => {
    fetchRevision({ rev2: () => revision('rev2'), rev3: fetchFailure });
    await openModal();

    act(() => {
      receiveConflict('rev3');
    });
    await retryButton();
    await clickResolve();

    expect(resolveButton()).toBeDisabled();
    expect(save).not.toHaveBeenCalled();
  });

  it('is refused when a version displayed later was not reported by a conflict', async () => {
    fetchRevision({
      rev2: () => revision('rev2'),
      rev3: () => revision('rev3'),
    });
    save.mockImplementation(async (revisionId, markdown, opts, onConflict) => {
      // the server's latest version is rev3
      if (revisionId !== 'rev3') {
        onConflict?.(conflictData('rev3'), markdown ?? '', save, opts);
      }
      return null;
    });
    const store = await openModal();

    act(() => {
      store.set(remoteRevisionIdAtom, 'rev3');
    });
    await waitFor(() => expect(latestBody()).toHaveTextContent('rev3'));
    expect(resolveButton()).toBeDisabled();
    expect(h.mergeDoc).toBe(`body of rev2`);
    confirmLatest();
    await clickResolve();

    expect(save.mock.calls.map(([revisionId]) => revisionId)).toEqual(['rev2']);
  });

  it('stays closed when a conflict arrives after Cancel', async () => {
    fetchRevision({
      rev2: () => revision('rev2'),
      rev3: () => revision('rev3'),
    });
    let report: () => void = () => {};
    save.mockImplementationOnce(
      (_, markdown, opts, onConflict) =>
        new Promise((resolve) => {
          report = () => {
            onConflict?.(conflictData('rev3'), markdown ?? '', save, opts);
            resolve(null);
          };
        }),
    );
    save.mockResolvedValue(null);
    await openModal();

    await clickResolve();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => {
      report();
    });
    expect(screen.queryByTestId('latest-body')).not.toBeInTheDocument();

    // the alert now leads to the version the conflict reported
    act(() => {
      h.openAlert?.();
    });
    await waitFor(() => expect(latestBody()).toHaveTextContent('rev3'));
    selectLatest();
    await clickResolve();
    expect(save.mock.calls.map(([revisionId]) => revisionId)).toEqual([
      'rev2',
      'rev3',
    ]);
  });

  it('moves on to the version reported by a further conflict', async () => {
    fetchRevision({
      rev2: () => revision('rev2'),
      rev3: () => revision('rev3'),
    });
    save.mockImplementationOnce(async (_, markdown, opts, onConflict) => {
      onConflict?.(conflictData('rev3'), markdown ?? '', save, opts);
      return null;
    });
    save.mockResolvedValue(null);
    await openModal();

    await clickResolve();
    await waitFor(() => expect(latestBody()).toHaveTextContent('rev3'));
    expect(resolveButton()).toBeDisabled();
    expect(h.mergeDoc).toBe(`body of rev2`);
    confirmLatest();
    await clickResolve();

    expect(save.mock.calls.map(([revisionId]) => revisionId)).toEqual([
      'rev2',
      'rev3',
    ]);
  });
});
