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

const socket = vi.hoisted(() => ({ emit: vi.fn(), on: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: () => socket }));
vi.mock('../context', () => ({ useIsGuestUser: () => false }));

describe('useSetupGlobalSocketForPage', () => {
  it('joins the room when a body is created on an empty page', async () => {
    const store = createStore();
    store.set(currentPageEmptyIdAtom, 'page1');
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(
      () => {
        useSetupGlobalSocket();
        useSetupGlobalSocketForPage();
        return useGlobalSocket();
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    socket.emit.mockClear();

    // the page keeps its id when it gets a body
    act(() => {
      store.set(currentPageEntityIdAtom, 'page1');
      store.set(currentPageEmptyIdAtom, undefined);
    });

    expect(socket.emit).toHaveBeenCalledWith(SocketEventName.JoinPage, {
      pageId: 'page1',
    });
  });
});
