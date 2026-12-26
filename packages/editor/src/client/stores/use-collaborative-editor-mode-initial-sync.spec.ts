import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCollaborativeEditorMode } from './use-collaborative-editor-mode.js';

const { providers, FakeProvider } = vi.hoisted(() => {
  const providers: InstanceType<typeof FakeProvider>[] = [];

  // Stands in for the network side of y-websocket
  class FakeProvider {
    private syncHandlers = new Set<(isSync: boolean) => void>();
    awareness = {
      setLocalStateField: () => {},
      setLocalState: () => {},
      getStates: () => new Map(),
      on: () => {},
      off: () => {},
    };
    constructor() {
      providers.push(this);
    }
    on(_event: 'sync', handler: (isSync: boolean) => void) {
      this.syncHandlers.add(handler);
    }
    off(_event: 'sync', handler: (isSync: boolean) => void) {
      this.syncHandlers.delete(handler);
    }
    emitSync(isSync: boolean) {
      for (const handler of this.syncHandlers) handler(isSync);
    }
    disconnect() {}
    destroy() {}
  }

  return { providers, FakeProvider };
});

vi.mock('y-websocket', () => ({ WebsocketProvider: FakeProvider }));

describe('useCollaborativeEditorMode: initial sync', () => {
  const onInitialSyncChange = vi.fn<(hasSynced: boolean) => void>();
  const lastReport = () => onInitialSyncChange.mock.lastCall?.[0] ?? false;

  beforeEach(() => {
    providers.length = 0;
    onInitialSyncChange.mockClear();
  });

  const render = async (pageId: string) => {
    const hook = renderHook(
      ({ isEnabled }) =>
        useCollaborativeEditorMode(isEnabled, undefined, {
          pageId,
          onInitialSyncChange,
        }),
      { initialProps: { isEnabled: true } },
    );
    await waitFor(() => expect(providers).toHaveLength(1));
    return hook;
  };

  it('reports no sync until the connection has synced', async () => {
    await render('page-a');
    expect(lastReport()).toBe(false);

    providers[0].emitSync(true);

    expect(lastReport()).toBe(true);
  });

  it('keeps reporting the sync when the connection drops afterwards', async () => {
    await render('page-b');
    providers[0].emitSync(true);

    providers[0].emitSync(false);

    expect(lastReport()).toBe(true);
  });

  it('forgets the sync when the editor is left and opened again', async () => {
    const { rerender } = await render('page-c');
    providers[0].emitSync(true);

    rerender({ isEnabled: false });
    rerender({ isEnabled: true });
    await waitFor(() => expect(providers).toHaveLength(2));

    // the document still holds the earlier content, which may be out of date
    expect(lastReport()).toBe(false);
  });
});
