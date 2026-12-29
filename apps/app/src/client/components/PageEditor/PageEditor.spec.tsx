import { globalEventTarget } from '@growi/core/dist/utils';
import { act, render, screen, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
    appendParagraph: vi.fn(),
    view: { state: { selection: { main: { anchor: 0, head: 0 } } } },
  },
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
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

describe('PageEditor: what has to wait for the initial sync', () => {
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
  /** those which do not go to the caret */
  const appendedParagraphs = () =>
    mocks.editor.appendParagraph.mock.calls.map(([text]) => text);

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

    it('is inserted right away, at the caret, while the page is being edited', () => {
      upload('a.txt')();
      upload('b.txt')();
      expect(insertedTexts()).toEqual([
        '[a.txt](/attachment/a.txt)\n',
        '[b.txt](/attachment/b.txt)\n',
      ]);
      expect(appendedParagraphs()).toEqual([]);
    });

    it('is inserted once, after the sync, when the upload finishes before it', () => {
      const finish = upload('a.txt');
      setHasSynced(false);
      finish();
      expect(appendedParagraphs()).toEqual([]);

      setHasSynced(true);
      expect(appendedParagraphs()).toEqual(['[a.txt](/attachment/a.txt)\n']);

      setHasSynced(false);
      setHasSynced(true);
      expect(appendedParagraphs()).toHaveLength(1);
    });

    it('is inserted on coming back when the upload finishes in the view', () => {
      const finish = upload('a.txt');
      switchTo(EditorMode.View);
      setHasSynced(false);
      finish();
      switchTo(EditorMode.Editor);
      expect(appendedParagraphs()).toEqual([]);

      setHasSynced(true);
      expect(appendedParagraphs()).toEqual(['[a.txt](/attachment/a.txt)\n']);
    });

    it('does not go to the caret when the upload finishes after coming back', () => {
      const finishA = upload('a.txt');
      const finishB = upload('b.txt');
      switchTo(EditorMode.View);
      setHasSynced(false);
      switchTo(EditorMode.Editor);
      setHasSynced(true);
      finishB();
      finishA();
      expect(appendedParagraphs()).toEqual([
        '[b.txt](/attachment/b.txt)\n',
        '[a.txt](/attachment/a.txt)\n',
      ]);
      expect(insertedTexts()).toEqual([]);

      upload('c.txt')();
      expect(insertedTexts()).toEqual(['[c.txt](/attachment/c.txt)\n']);
    });

    it('waits for its own page while another one is being edited', () => {
      const finish = upload('a.txt');
      moveTo('another-page-id');
      finish();
      setHasSynced(true);
      expect(appendedParagraphs()).toEqual([]);

      moveTo('page-id');
      expect(appendedParagraphs()).toEqual([]);
      setHasSynced(true);
      expect(appendedParagraphs()).toEqual(['[a.txt](/attachment/a.txt)\n']);
    });

    it('is inserted only into its own page when those of two pages are waiting', () => {
      const finishA = upload('a.txt');
      moveTo('another-page-id');
      setHasSynced(true);
      const finishB = upload('b.txt');
      switchTo(EditorMode.View);
      setHasSynced(false);
      finishA();
      finishB();

      switchTo(EditorMode.Editor);
      setHasSynced(true);
      expect(appendedParagraphs()).toEqual(['[b.txt](/attachment/b.txt)\n']);

      moveTo('page-id');
      setHasSynced(true);
      expect(appendedParagraphs()).toEqual([
        '[b.txt](/attachment/b.txt)\n',
        '[a.txt](/attachment/a.txt)\n',
      ]);
      expect(insertedTexts()).toEqual([]);
    });

    it('is inserted in the order in which the uploads finish', () => {
      const finishA = upload('a.txt');
      const finishB = upload('b.txt');
      switchTo(EditorMode.View);
      setHasSynced(false);
      finishB();
      finishA();

      switchTo(EditorMode.Editor);
      setHasSynced(true);
      expect(appendedParagraphs()).toEqual([
        '[b.txt](/attachment/b.txt)\n[a.txt](/attachment/a.txt)\n',
      ]);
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
