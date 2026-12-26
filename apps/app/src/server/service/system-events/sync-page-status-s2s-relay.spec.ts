import EventEmitter from 'node:events';
import { mock } from 'vitest-mock-extended';

import type Crowi from '~/server/crowi';

import SyncPageStatusService from './sync-page-status';

// The service's constructor wires listeners onto crowi.events.page, so provide
// a real emitter for it (the relay under test does not depend on these).
const crowiWithPageEvents = () =>
  mock<Crowi>({
    events: {
      page: new EventEmitter() as unknown as Crowi['events']['page'],
    },
  });

/**
 * On the node that *receives* an S2S page-status message, the relay must emit
 * only into the page room, not to the whole default namespace: a namespace-wide
 * emit reaches every socket on the receiving node regardless of view permission.
 */
describe('SyncPageStatusService.handleS2sMessage', () => {
  const build = () => {
    const roomEmit = vi.fn();
    const defaultSocket = {
      // the room-scoped path under test
      in: vi.fn(() => ({ emit: roomEmit })),
      // the namespace-wide broadcast that must NOT be used
      emit: vi.fn(),
    };
    const socketIoService = {
      isInitialized: true,
      getDefaultSocket: () => defaultSocket,
    };
    const service = new SyncPageStatusService(
      crowiWithPageEvents(),
      undefined,
      socketIoService,
    );
    return { service, defaultSocket, roomEmit };
  };

  it('relays a page:update into the page room, never to the whole namespace', async () => {
    const { service, defaultSocket, roomEmit } = build();
    // The payload carries only metadata (no body); the relay must still reach
    // only the page room so the room's view authorization is respected.
    const s2cMessageBody = {
      s2cMessagePageUpdated: { pageId: 'abc123', revisionId: 'rev-1' },
    };

    await service.handleS2sMessage({
      socketIoEventName: 'page:update',
      s2cMessageBody,
    });

    expect(defaultSocket.in).toHaveBeenCalledWith('page:abc123');
    expect(roomEmit).toHaveBeenCalledWith('page:update', s2cMessageBody);
    // must not broadcast to every socket on this node
    expect(defaultSocket.emit).not.toHaveBeenCalled();
  });

  it('omits revisionBody from a relayed message', async () => {
    const { service, roomEmit } = build();
    const metadata = { pageId: 'abc123', revisionId: 'rev-1' };

    await service.handleS2sMessage({
      socketIoEventName: 'page:update',
      s2cMessageBody: {
        s2cMessagePageUpdated: { ...metadata, revisionBody: 'body' },
      },
    });

    expect(roomEmit).toHaveBeenCalledWith('page:update', {
      s2cMessagePageUpdated: metadata,
    });
  });

  it('scopes a pageSeenUsersUpdated message (pageId at the top level) to the page room', async () => {
    const { service, defaultSocket, roomEmit } = build();
    const s2cMessageBody = { pageId: 'def456' };

    await service.handleS2sMessage({
      socketIoEventName: 'page:seenUsersUpdated',
      s2cMessageBody,
    });

    expect(defaultSocket.in).toHaveBeenCalledWith('page:def456');
    expect(roomEmit).toHaveBeenCalledWith(
      'page:seenUsersUpdated',
      s2cMessageBody,
    );
    expect(defaultSocket.emit).not.toHaveBeenCalled();
  });

  it('does not emit at all when the message carries no pageId', async () => {
    const { service, defaultSocket, roomEmit } = build();

    await service.handleS2sMessage({
      socketIoEventName: 'page:update',
      s2cMessageBody: {},
    });

    expect(defaultSocket.in).not.toHaveBeenCalled();
    expect(roomEmit).not.toHaveBeenCalled();
    expect(defaultSocket.emit).not.toHaveBeenCalled();
  });

  it('does nothing when the socket.io service is not initialized', async () => {
    const roomEmit = vi.fn();
    const defaultSocket = {
      in: vi.fn(() => ({ emit: roomEmit })),
      emit: vi.fn(),
    };
    const socketIoService = {
      isInitialized: false,
      getDefaultSocket: () => defaultSocket,
    };
    const service = new SyncPageStatusService(
      crowiWithPageEvents(),
      undefined,
      socketIoService,
    );

    await service.handleS2sMessage({
      socketIoEventName: 'page:update',
      s2cMessageBody: { s2cMessagePageUpdated: { pageId: 'abc123' } },
    });

    expect(defaultSocket.in).not.toHaveBeenCalled();
    expect(defaultSocket.emit).not.toHaveBeenCalled();
  });
});
