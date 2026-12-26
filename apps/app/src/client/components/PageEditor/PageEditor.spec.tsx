import { globalEventTarget } from '@growi/core/dist/utils';
import { act, render, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Save } from './PageEditor';
import { PageEditorSubstance } from './PageEditor';

type EditorProps = {
  onSave: () => Promise<void>;
  onInitialSyncChange: (hasSynced: boolean) => void;
};

const mocks = vi.hoisted(() => ({
  updatePage: vi.fn(),
  toastWarning: vi.fn(),
  onConflict: vi.fn(),
  editorProps: {} as { current?: unknown },
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/client/util/toastr', () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: mocks.toastWarning,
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
  useCurrentPageId: () => 'page-id',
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
  const data = { getDocString: () => 'editor content' };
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

const setSynced = (hasSynced: boolean) =>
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
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updatePage.mockResolvedValue({ page: { _id: 'page-id' } });
    render(
      <Provider store={createStore()}>
        <PageEditorSubstance visibility />
      </Provider>,
    );
  });

  it.each(
    Object.keys(saveOperations) as (keyof typeof saveOperations)[],
  )('saves the editor content with %s only once synced', async (name) => {
    await saveOperations[name]();

    expect(mocks.updatePage).not.toHaveBeenCalled();
    expect(mocks.toastWarning).toHaveBeenCalledWith(
      'page_edit.not_saved_before_sync',
      expect.anything(),
    );

    setSynced(true);
    await saveOperations[name]();

    expect(mocks.updatePage).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'editor content' }),
    );
  });

  it('saves the body chosen in the conflict resolution even when not synced', async () => {
    mocks.updatePage.mockRejectedValueOnce({ remote: {} });
    setSynced(true);
    await saveOperations['the Update button']();
    await waitFor(() => expect(mocks.onConflict).toHaveBeenCalled());
    const save: Save = mocks.onConflict.mock.calls[0][2];

    setSynced(false);
    await act(async () => {
      await save('latest-rev-id', 'resolved body');
    });

    expect(mocks.updatePage).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: 'resolved body' }),
    );
  });
});
