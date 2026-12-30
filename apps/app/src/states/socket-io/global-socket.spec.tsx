import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';

import { SocketEventName } from '~/interfaces/websocket';

import {
  currentPageEmptyIdAtom,
  currentPageEntityIdAtom,
} from '../page/internal-atoms';
import {
  useGlobalSocket,
  useSetupGlobalSocket,
  useSetupGlobalSocketForPage,
} from './global-socket';

const { socket, reconnect } = vi.hoisted(() => {
  const connectListeners = new Set<() => void>();
  return {
    socket: {
      emit: vi.fn(),
      on: vi.fn((event: string, listener: () => void) => {
        if (event === 'connect') connectListeners.add(listener);
      }),
      off: vi.fn((event: string, listener: () => void) => {
        if (event === 'connect') connectListeners.delete(listener);
      }),
    },
    reconnect: () => {
      for (const listener of connectListeners) listener();
    },
  };
});

vi.mock('socket.io-client', () => ({ io: () => socket }));
vi.mock('../context', () => ({ useIsGuestUser: () => false }));

const setup = async (store: ReturnType<typeof createStore>) => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
  const view = renderHook(
    () => {
      useSetupGlobalSocket();
      useSetupGlobalSocketForPage();
      return useGlobalSocket();
    },
    { wrapper },
  );
  await waitFor(() => expect(view.result.current).not.toBeNull());
  return view;
};

const joinedPageIds = () =>
  socket.emit.mock.calls
    .filter(([event]) => event === SocketEventName.JoinPage)
    .map(([, payload]) => payload.pageId);

describe('useSetupGlobalSocketForPage', () => {
  beforeEach(() => {
    socket.emit.mockClear();
  });

  it('joins the room when a body is created on an empty page', async () => {
    const store = createStore();
    store.set(currentPageEmptyIdAtom, 'page1');
    const { unmount } = await setup(store);
    socket.emit.mockClear();

    // the page keeps its id when it gets a body
    act(() => {
      store.set(currentPageEntityIdAtom, 'page1');
      store.set(currentPageEmptyIdAtom, undefined);
    });

    expect(joinedPageIds()).toEqual(['page1']);
    unmount();
  });

  it('rejoins only the current page room on reconnect', async () => {
    const store = createStore();
    store.set(currentPageEntityIdAtom, 'page1');
    const { unmount } = await setup(store);

    socket.emit.mockClear();
    reconnect();
    expect(joinedPageIds()).toEqual(['page1']);

    act(() => {
      store.set(currentPageEntityIdAtom, 'page2');
    });
    socket.emit.mockClear();
    reconnect();
    expect(joinedPageIds()).toEqual(['page2']);

    unmount();
    socket.emit.mockClear();
    reconnect();
    expect(joinedPageIds()).toEqual([]);
  });
});
