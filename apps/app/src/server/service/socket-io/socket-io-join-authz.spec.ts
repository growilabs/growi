import type { IncomingMessage } from 'node:http';
import type { IUserHasId } from '@growi/core';
import mongoose from 'mongoose';
import type { Server, Socket } from 'socket.io';
import { mock } from 'vitest-mock-extended';

import { SocketEventName } from '~/interfaces/websocket';
import type Crowi from '~/server/crowi';

import { SocketIoService } from './socket-io';

/**
 * The join:page handler must consult Page.isAccessiblePageByViewer and join the
 * page room only when it allows the viewer. The ACL's own semantics
 * (public/owner/group, guest) are covered by page.integ.ts, so the check is
 * stubbed here and only the handler's wiring is asserted.
 */
describe('SocketIoService join:page authorization', () => {
  let isAccessiblePageByViewer: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    isAccessiblePageByViewer = vi.fn();
    // The handler only calls Page.isAccessiblePageByViewer, so a stub with just
    // that is enough; a full mock<PageModel> cannot be inferred here (PageModel
    // is a constructor type with an index signature) and mongoose.model is
    // heavily overloaded, so assert the stub onto the overload's return type.
    vi.spyOn(mongoose, 'model').mockReturnValue({
      isAccessiblePageByViewer,
    } as unknown as ReturnType<typeof mongoose.model>);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Register the join and leave handlers on one mock socket and return its spies
   * and handler map. socket.data must be a real object: getDesiredPageRooms stores
   * the per-socket intent set there.
   */
  const setup = (user: IUserHasId | undefined) => {
    const service = new SocketIoService(mock<Crowi>());
    const io = mock<Server>();
    service.io = io;
    // join and leave register separate io.on('connection') listeners.
    service.setupDefaultSocketJoinRoomsEventHandler();
    service.setupDefaultSocketLeaveRoomsEventHandler();

    const onConnections = io.on.mock.calls
      .filter((call) => call[0] === 'connection')
      .map((call) => call[1] as (socket: Socket) => void);
    if (onConnections.length < 2) {
      throw new Error('connection handlers were not registered');
    }

    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const join = vi.fn();
    const leave = vi.fn();
    const request = mock<IncomingMessage & { user?: IUserHasId }>({ user });
    const socket = mock<Socket>({ join, leave, request });
    // getDesiredPageRooms stores the per-socket intent set on socket.data, so it
    // must be a real object (production sets socket.data = {} on connection), not
    // the deep-mock proxy the partial would leave in place.
    socket.data = {};
    socket.on.mockImplementation((event: string, handler) => {
      handlers.set(event, handler as (...args: unknown[]) => unknown);
      return socket;
    });

    // Attach both listeners to the same socket so they share socket.data.
    for (const onConnection of onConnections) {
      onConnection(socket);
    }

    return { join, leave, handlers };
  };

  const getHandler = (
    handlers: Map<string, (...args: unknown[]) => unknown>,
    event: string,
  ) => {
    const handler = handlers.get(event);
    if (handler == null) {
      throw new Error(`${event} handler was not registered`);
    }
    return handler;
  };

  /**
   * Fire a join:page for the given viewer and return the socket.join spy.
   */
  const emitJoinPage = async (
    user: IUserHasId | undefined,
    pageId: string,
  ): Promise<ReturnType<typeof vi.fn>> => {
    const { join, handlers } = setup(user);
    await getHandler(handlers, SocketEventName.JoinPage)({ pageId });
    return join;
  };

  it('joins the page room when the viewer may access the page', async () => {
    isAccessiblePageByViewer.mockResolvedValue(true);
    const user = mock<IUserHasId>();

    const join = await emitJoinPage(user, 'page-1');

    expect(isAccessiblePageByViewer).toHaveBeenCalledWith('page-1', user);
    expect(join).toHaveBeenCalledWith('page:page-1');
  });

  it('does not join the page room when the viewer may not access the page', async () => {
    isAccessiblePageByViewer.mockResolvedValue(false);

    const join = await emitJoinPage(mock<IUserHasId>(), 'page-1');

    expect(join).not.toHaveBeenCalled();
  });

  it('authorizes a guest (no user) through the ACL and does not join when denied', async () => {
    isAccessiblePageByViewer.mockResolvedValue(false);

    const join = await emitJoinPage(undefined, 'page-1');

    expect(isAccessiblePageByViewer).toHaveBeenCalledWith('page-1', undefined);
    expect(join).not.toHaveBeenCalled();
  });

  it('does not join when the access check throws (fail closed)', async () => {
    isAccessiblePageByViewer.mockRejectedValue(new Error('db error'));

    const join = await emitJoinPage(mock<IUserHasId>(), 'page-1');

    expect(join).not.toHaveBeenCalled();
  });

  it('does not join a room that was left while the ACL check was still pending (async-join / sync-leave race)', async () => {
    // Hold the ACL check open so a leave:page can land before it resolves.
    let resolveAcl: (v: boolean) => void = () => {};
    isAccessiblePageByViewer.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveAcl = resolve;
      }),
    );

    const { join, leave, handlers } = setup(mock<IUserHasId>());
    const joinPromise = getHandler(
      handlers,
      SocketEventName.JoinPage,
    )({
      pageId: 'page-1',
    });
    // leave arrives while the join is still awaiting authorization
    getHandler(handlers, SocketEventName.LeavePage)({ pageId: 'page-1' });
    resolveAcl(true);
    await joinPromise;

    // The leave must win: the socket is not left in the stale room.
    expect(join).not.toHaveBeenCalledWith('page:page-1');
    expect(leave).toHaveBeenCalledWith('page:page-1');
  });
});
