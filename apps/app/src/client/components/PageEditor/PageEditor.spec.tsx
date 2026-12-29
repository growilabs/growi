import { globalEventTarget } from '@growi/core/dist/utils';
import { act, render, screen, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { toastError, toastWarning } from '~/client/util/toastr';
import { EditorMode, useSetReservedNextCaretLine } from '~/states/ui/editor';
import { editorModeAtom } from '~/states/ui/editor/editor-mode';

import type { Save } from './PageEditor';
import { PageEditorSubstance } from './PageEditor';

type EditorProps = {
  onSave: () => Promise<void>;
  onUpload: (files: File[]) => void;
  onSyncedPageChange: (pageId: string | undefined) => void;
};

const mocks = vi.hoisted(() => ({
  updatePage: vi.fn(),
  onConflict: vi.fn(),
  pageId: undefined as string | undefined,
  uploadAttachments: vi.fn(),
  editorProps: {} as { current?: unknown },
  editor: {
    getDocString: () => 'editor content',
    focus: () => {},
    setCaretLine: vi.fn(),
    insertText: vi.fn(),
    view: { state: { selection: { main: { anchor: 0, head: 0 } } } },
  },
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { fileName: string }) =>
      options == null ? key : `${key}: ${options.fileName}`,
  }),
}));
vi.mock('~/client/util/toastr', () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
}));
vi.mock('~/client/services/update-page', () => ({
  useUpdatePage: () => mocks.updatePage,
  extractRemoteRevisionDataFromErrorObj: (error: { remote?: unknown }) =>
    error.remote,
}));
vi.mock('~/client/services/page-operation', () => ({
  useUpdateStateAfterSave: () => undefined,
}));
vi.mock('~/client/services/upload-attachments', () => ({
  uploadAttachments: mocks.uploadAttachments,
}));
vi.mock('~/states/page', () => ({
  useCurrentPageData: () => ({ _id: 'page-id', revision: { _id: 'rev-id' } }),
  useCurrentPageId: () => mocks.pageId,
  useCurrentPagePath: () => '/page',
  useIsEditable: () => true,
  useIsUntitledPage: () => false,
  usePageNotFound: () => false,
}));
vi.mock('~/states/page/hooks', () => ({ useTemplateBody: () => undefined }));
vi.mock('~/states/global', () => ({
  useCurrentPathname: () => '/page',
  useCurrentUser: () => undefined,
}));
vi.mock('~/services/layout/use-should-expand-content', () => ({
  useShouldExpandContent: () => false,
}));
vi.mock('~/stores/editor', () => ({
  useEditorSettings: () => ({ data: undefined }),
}));
vi.mock('~/stores/page', () => ({
  useSWRxCurrentGrantData: () => ({ mutate: vi.fn() }),
}));
vi.mock('~/stores/page-listing', () => ({
  mutatePageTree: vi.fn(),
  mutateRecentlyUpdated: vi.fn(),
}));
vi.mock('~/stores/renderer', () => ({
  usePreviewOptions: () => ({ data: {} }),
}));
vi.mock('~/stores-universal/use-next-themes', () => ({
  useNextThemes: () => ({ resolvedTheme: 'light' }),
}));
vi.mock('@growi/editor', () => ({
  GlobalCodeMirrorEditorKey: { MAIN: 'main' },
  useSetResolvedTheme: () => vi.fn(),
}));
vi.mock('@growi/editor/dist/client/stores/codemirror-editor', () => ({
  useCodeMirrorEditorIsolated: () => ({ data: mocks.editor }),
  useGetCodeMirrorEditorIsolated: () => () => mocks.editor,
}));
vi.mock('@growi/editor/dist/client/components/CodeMirrorEditorMain', () => ({
  CodeMirrorEditorMain: (props: unknown) => {
    mocks.editorProps.current = props;
    return null;
  },
}));
vi.mock('./conflict', () => ({
  useConflictEffect: () => undefined,
  useConflictResolver: () => mocks.onConflict,
}));
vi.mock('./EditorGuideModal/dynamic', () => ({
  EditorGuideModalLazyLoaded: () => null,
}));
vi.mock('./EditorNavbar', () => ({ EditorNavbar: () => null }));
vi.mock('./EditorNavbarBottom', () => ({ EditorNavbarBottom: () => null }));
vi.mock('./Preview', () => ({ default: () => null }));
vi.mock('./scroll-sync', () => ({
  useScrollSync: () => ({
    scrollEditorHandler: vi.fn(),
    scrollPreviewHandler: vi.fn(),
  }),
}));
vi.mock('./use-fit-to-visual-viewport', () => ({
  useFitToVisualViewport: () => undefined,
}));
vi.mock('../GrowiEditor.vendor-styles.prebuilt', () => ({}));

const editor = () => mocks.editorProps.current as EditorProps;

const setHasSynced = (hasSynced: boolean) =>
  act(() => editor().onSyncedPageChange(hasSynced ? mocks.pageId : undefined));

const saveOperations = {
  'the Update button': async () => {
    await act(async () => {
      globalEventTarget.dispatchEvent(
        new CustomEvent('saveAndReturnToView', { detail: {} }),
      );
    });
  },
  'the shortcut key': async () => {
    await act(() => editor().onSave());
  },
};

describe('PageEditor: saving and the initial sync', () => {
  const ui = () => (
    <Provider store={store}>
      <PageEditorSubstance visibility />
    </Provider>
  );
  let store: ReturnType<typeof createStore>;
  let rerender: ReturnType<typeof render>['rerender'];

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pageId = 'page-id';
    store = createStore();
    store.set(editorModeAtom, EditorMode.Editor);
    mocks.updatePage.mockResolvedValue({ page: { _id: 'page-id' } });
    ({ rerender } = render(ui()));
  });

  it.each(
    Object.keys(saveOperations) as (keyof typeof saveOperations)[],
  )('saves the editor content with %s only once synced', async (name) => {
    await saveOperations[name]();
    expect(mocks.updatePage).not.toHaveBeenCalled();

    setHasSynced(true);
    await saveOperations[name]();

    expect(mocks.updatePage).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'editor content' }),
    );
  });

  it('saves the body chosen in the conflict resolution even when not synced', async () => {
    mocks.updatePage.mockRejectedValueOnce({ remote: {} });
    setHasSynced(true);
    await saveOperations['the Update button']();
    await waitFor(() => expect(mocks.onConflict).toHaveBeenCalled());
    const save: Save = mocks.onConflict.mock.calls[0][2];

    setHasSynced(false);
    await act(async () => {
      await save('latest-rev-id', 'resolved body');
    });

    expect(mocks.updatePage).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: 'resolved body' }),
    );
  });

  it('keeps telling why it cannot be saved until the editor has synced', async () => {
    expect((await screen.findByRole('status')).textContent).toBe(
      'page_edit.waiting_for_first_sync',
    );

    setHasSynced(true);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('waits for the sync only while there is a page to sync', async () => {
    await screen.findByRole('status');

    mocks.pageId = undefined;
    rerender(ui());
    expect(screen.queryByRole('status')).toBeNull();

    mocks.pageId = 'created-page-id';
    rerender(ui());
    expect(await screen.findByRole('status')).toBeTruthy();
  });
});

describe('PageEditor: what gets ready at any time', () => {
  let store: ReturnType<typeof createStore>;
  let rerender: ReturnType<typeof render>['rerender'];
  let reserveCaretLine: (line: number) => void;

  const Reserve = () => {
    reserveCaretLine = useSetReservedNextCaretLine();
    return null;
  };
  const ui = () => (
    <Provider store={store}>
      <Reserve />
      <PageEditorSubstance visibility />
    </Provider>
  );
  const switchTo = (mode: EditorMode) =>
    act(() => store.set(editorModeAtom, mode));
  const moveTo = (pageId: string) => {
    mocks.pageId = pageId;
    rerender(ui());
  };

  /** @returns finishes the upload */
  const upload = (name: string) => {
    act(() => editor().onUpload([new File([''], name)]));
    const { onUploaded } = mocks.uploadAttachments.mock.lastCall?.[2] ?? {};
    return () =>
      act(() =>
        onUploaded({
          originalName: name,
          fileFormat: 'text/plain',
          filePathProxied: `/attachment/${name}`,
        }),
      );
  };
  const insertedTexts = () =>
    mocks.editor.insertText.mock.calls.map(([text]) => text);
  const warnings = () =>
    vi.mocked(toastWarning).mock.calls.map(([content]) => content);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pageId = 'page-id';
    mocks.editor.view.state.selection.main = { anchor: 0, head: 0 };
    store = createStore();
    store.set(editorModeAtom, EditorMode.Editor);
    ({ rerender } = render(ui()));
  });

  describe('the link to an uploaded file', () => {
    beforeEach(() => setHasSynced(true));

    it('is inserted while the page is being edited', () => {
      upload('a.txt')();
      upload('b.txt')();
      expect(insertedTexts()).toEqual([
        '[a.txt](/attachment/a.txt)\n',
        '[b.txt](/attachment/b.txt)\n',
      ]);
      expect(warnings()).toEqual([]);
    });

    it('is inserted when the upload finishes after coming back', () => {
      const finish = upload('a.txt');
      setHasSynced(false);
      setHasSynced(true);
      finish();
      expect(insertedTexts()).toEqual(['[a.txt](/attachment/a.txt)\n']);
      expect(warnings()).toEqual([]);
    });

    it.each<[string, () => void]>([
      [
        'in the view',
        () => {
          switchTo(EditorMode.View);
          setHasSynced(false);
        },
      ],
      ['before the sync', () => setHasSynced(false)],
      [
        'while another page is being edited',
        () => {
          moveTo('another-page-id');
          setHasSynced(true);
        },
      ],
    ])('is not inserted, also not later, and the user is told once for each file, when the upload finishes %s', (_name, leave) => {
      const finishA = upload('a.txt');
      const finishB = upload('b.txt');
      leave();
      finishA();
      finishB();

      switchTo(EditorMode.Editor);
      moveTo('page-id');
      setHasSynced(true);
      expect(insertedTexts()).toEqual([]);
      expect(warnings()).toEqual([
        'page_edit.uploaded_without_link: a.txt',
        'page_edit.uploaded_without_link: b.txt',
      ]);
    });

    it('is not mentioned when the upload fails', () => {
      upload('a.txt');
      setHasSynced(false);
      const error = new Error('failed');
      mocks.uploadAttachments.mock.lastCall?.[2].onError(error);
      expect(vi.mocked(toastError).mock.calls).toEqual([[error]]);
      expect(warnings()).toEqual([]);
    });
  });

  describe('the line of the heading whose edit button was clicked', () => {
    it('gets the caret once, after the sync', () => {
      act(() => reserveCaretLine(5));
      expect(mocks.editor.setCaretLine).not.toHaveBeenCalled();

      setHasSynced(true);
      expect(mocks.editor.setCaretLine.mock.calls).toEqual([[5]]);

      setHasSynced(false);
      setHasSynced(true);
      expect(mocks.editor.setCaretLine).toHaveBeenCalledTimes(1);
    });

    it('gives way to where the user has put the caret meanwhile', () => {
      act(() => reserveCaretLine(5));
      mocks.editor.view.state.selection.main = { anchor: 3, head: 3 };

      setHasSynced(true);

      expect(mocks.editor.setCaretLine).not.toHaveBeenCalled();
    });
  });

  it('leaves the caret alone when no heading was clicked', () => {
    setHasSynced(true);
    expect(mocks.editor.setCaretLine).not.toHaveBeenCalled();
  });
});
