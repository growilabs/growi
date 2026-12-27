import { globalEventTarget } from '@growi/core/dist/utils';
import { act, render, screen, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Save } from './PageEditor';
import { PageEditorSubstance } from './PageEditor';

type EditorProps = {
  onSave: () => Promise<void>;
  onInitialSyncChange: (hasSynced: boolean) => void;
  isInputLocked: boolean;
};

const mocks = vi.hoisted(() => ({
  updatePage: vi.fn(),
  onConflict: vi.fn(),
  pageId: undefined as string | undefined,
  editorProps: {} as { current?: unknown },
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/client/util/toastr', () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
}));
vi.mock('~/states/ui/editor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/states/ui/editor')>()),
  useEditorMode: () => ({
    editorMode: 'editor',
    setEditorMode: vi.fn(),
  }),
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
  uploadAttachments: vi.fn(),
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
vi.mock('@growi/editor/dist/client/stores/codemirror-editor', () => {
  const data = { getDocString: () => 'editor content', focus: () => {} };
  return { useCodeMirrorEditorIsolated: () => ({ data }) };
});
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
  act(() => editor().onInitialSyncChange(hasSynced));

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

  it('refuses input and keeps telling why until the editor has synced', async () => {
    expect(editor().isInputLocked).toBe(true);
    expect((await screen.findByRole('status')).textContent).toBe(
      'page_edit.waiting_for_first_sync',
    );

    setHasSynced(true);
    expect(editor().isInputLocked).toBe(false);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('waits for the sync only while there is a page to sync', async () => {
    await screen.findByRole('status');

    mocks.pageId = undefined;
    rerender(ui());
    expect(editor().isInputLocked).toBe(false);
    expect(screen.queryByRole('status')).toBeNull();

    mocks.pageId = 'created-page-id';
    rerender(ui());
    expect(editor().isInputLocked).toBe(true);
    expect(await screen.findByRole('status')).toBeTruthy();
  });
});
