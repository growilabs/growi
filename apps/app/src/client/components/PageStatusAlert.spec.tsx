import type { IPagePopulatedToShowRevision } from '@growi/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import {
  currentPageDataAtom,
  currentPageEntityIdAtom,
} from '~/states/page/internal-atoms';
import { EditorMode, useSetSyncedPageId } from '~/states/ui/editor';
import { editorModeAtom } from '~/states/ui/editor/editor-mode';
import { usePageStatusAlertActions } from '~/states/ui/modal/page-status-alert';

import { PageStatusAlert } from './PageStatusAlert';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/states/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/states/context')>()),
  useIsGuestUser: () => false,
  useIsReadOnlyUser: () => false,
}));
vi.mock('~/stores/page', () => ({ useIsRevisionOutdated: () => true }));

const setup = (mode: EditorMode) => {
  const store = createStore();
  store.set(currentPageEntityIdAtom, 'page1');
  store.set(
    currentPageDataAtom,
    mock<IPagePopulatedToShowRevision>({ _id: 'page1' }),
  );
  store.set(editorModeAtom, mode);

  const onResolveConflict = vi.fn();
  let setSyncedPageId: ReturnType<typeof useSetSyncedPageId>;
  const Opener = () => {
    const { open } = usePageStatusAlertActions();
    setSyncedPageId = useSetSyncedPageId();
    return (
      <button type="button" onClick={() => open({ onResolveConflict })}>
        open
      </button>
    );
  };
  render(
    <Provider store={store}>
      <Opener />
      <PageStatusAlert />
    </Provider>,
  );
  fireEvent.click(screen.getByText('open'));

  return {
    onResolveConflict,
    sync: () => act(() => setSyncedPageId('page1')),
    clickResolve: () =>
      fireEvent.click(
        screen.getByText('modal_resolve_conflict.resolve_conflict'),
      ),
  };
};

describe('PageStatusAlert: resolving a conflict', () => {
  it('cannot be started in the editor until it has synced', () => {
    const { onResolveConflict, sync, clickResolve } = setup(EditorMode.Editor);

    clickResolve();
    expect(onResolveConflict).not.toHaveBeenCalled();

    sync();
    clickResolve();
    expect(onResolveConflict).toHaveBeenCalledTimes(1);
  });

  it('can be started from the view, which has nothing to sync', () => {
    const { onResolveConflict, clickResolve } = setup(EditorMode.View);

    clickResolve();
    expect(onResolveConflict).toHaveBeenCalledTimes(1);
  });
});
