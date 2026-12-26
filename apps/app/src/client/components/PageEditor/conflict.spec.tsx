import { renderHook } from '@testing-library/react';

import { useConflictEffect } from './conflict';

const h = vi.hoisted(() => ({
  openAlert: vi.fn(),
  socket: { on: vi.fn(), off: vi.fn() },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/states/page', () => ({
  useCurrentPageData: () => ({ _id: 'page1', revision: { _id: 'rev1' } }),
  useCurrentPageId: () => 'page1',
  useSetRemoteLatestPageData: () => vi.fn(),
}));
vi.mock('~/states/socket-io', () => ({ useGlobalSocket: () => h.socket }));
vi.mock('~/states/ui/editor', () => ({
  EditorMode: { Editor: 'editor' },
  useEditorMode: () => ({ editorMode: 'editor' }),
}));
vi.mock('~/states/ui/modal/conflict-diff', () => ({
  useConflictDiffModalActions: () => ({ open: vi.fn(), close: vi.fn() }),
}));
vi.mock('~/states/ui/modal/page-status-alert', () => ({
  usePageStatusAlertActions: () => ({ open: h.openAlert, close: vi.fn() }),
}));
vi.mock('@growi/editor/dist/client/stores/codemirror-editor', () => ({
  useCodeMirrorEditorIsolated: () => ({}),
}));
vi.mock('../../services/page-operation', () => ({
  useUpdateStateAfterSave: () => undefined,
}));

describe('useConflictEffect', () => {
  it.each([
    ['another page', 'page2', 0],
    ['the current page', 'page1', 1],
  ])('handles an update for %s', (_, pageId, alerts) => {
    h.openAlert.mockClear();
    h.socket.on.mockClear();
    renderHook(() => useConflictEffect());
    const [, onPageUpdated] = h.socket.on.mock.calls[0];

    onPageUpdated({
      s2cMessagePageUpdated: { pageId, revisionId: 'rev2' },
    });

    expect(h.openAlert).toHaveBeenCalledTimes(alerts);
  });
});
