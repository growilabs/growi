import { useCallback, useEffect } from 'react';
import { atom, useAtomValue, useSetAtom } from 'jotai';
import type { Socket } from 'socket.io-client';

import { SocketEventName } from '~/interfaces/websocket';
import { useCurrentPageId } from '~/states/page';
import loggerFactory from '~/utils/logger';

import { useIsGuestUser } from '../context';

const logger = loggerFactory('growi:states:websocket');

// Constants
export const GLOBAL_SOCKET_NS = '/';

// WebSocket connection atom
const globalSocketAtom = atom<Socket | null>(null);

/**
 * Hook to get WebSocket connection
 */
export const useGlobalSocket = (): Socket | null =>
  useAtomValue(globalSocketAtom);

/**
 * Hook to initialize WebSocket connection
 * Alternative to useSetupGlobalSocket
 */
export const useSetupGlobalSocket = (): void => {
  const setSocket = useSetAtom(globalSocketAtom);
  const socket = useAtomValue(globalSocketAtom);

  const isGuestUser = useIsGuestUser();

  const initializeSocket = useCallback(async () => {
    try {
      // Dynamic import of socket.io-client
      const { io } = await import('socket.io-client');
      const newSocket = io(GLOBAL_SOCKET_NS, {
        transports: ['websocket'],
      });

      // Error handling
      newSocket.on('error', (err) => {
        logger.error({ err }, 'Socket error');
      });
      newSocket.on('connect_error', (err) => {
        logger.error({ err }, 'Failed to connect with websocket.');
      });

      // Store connection in atom
      setSocket(newSocket);
    } catch (error) {
      logger.error({ err: error }, 'Failed to initialize WebSocket');
    }
  }, [setSocket]);

  useEffect(() => {
    if (!isGuestUser && socket == null) {
      initializeSocket();
    }
  }, [isGuestUser, socket, initializeSocket]);
};

/**
 * Hook for page-specific WebSocket room management
 * Alternative to useSetupGlobalSocketForPage
 */
export const useSetupGlobalSocketForPage = (): void => {
  const socket = useAtomValue(globalSocketAtom);
  // Not the id of an empty page: the server refuses to join one, and the id stays
  // the same when a body is created there, so no join would ever follow
  const pageId = useCurrentPageId();

  useEffect(() => {
    if (socket == null || pageId == null) {
      return;
    }

    const join = () => {
      socket.emit(SocketEventName.JoinPage, { pageId });
    };
    join();
    // The server forgets a socket's rooms when the connection drops
    socket.on('connect', join);

    return () => {
      socket.off('connect', join);
      socket.emit(SocketEventName.LeavePage, { pageId });
    };
  }, [pageId, socket]);
};
