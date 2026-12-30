import type { IncomingMessage } from 'node:http';
import type { IUserHasId } from '@growi/core/dist/interfaces';
import expressSession from 'express-session';
import mongoose from 'mongoose';
import passport from 'passport';
import type { Namespace, Socket } from 'socket.io';
import { Server } from 'socket.io';

import { SocketEventName } from '~/interfaces/websocket';
import type { PageDocument, PageModel } from '~/server/models/page';
import loggerFactory from '~/utils/logger';

import type Crowi from '../../crowi';
import adminRequiredFactory from '../../middlewares/admin-required';
import loginRequiredFactory from '../../middlewares/login-required';
import { configManager } from '../config-manager';
import { getRoomNameWithId, RoomPrefix } from './helper';

const logger = loggerFactory('growi:service:socket-io');

type RequestWithUser = IncomingMessage & { user: IUserHasId };

/**
 * Per-socket set of page rooms this socket currently wants to be in. It makes the
 * async join:page / sync leave:page pair race-safe: see the join:page handler.
 */
const getDesiredPageRooms = (socket: Socket): Set<string> => {
  const data = socket.data as { desiredPageRooms?: Set<string> };
  data.desiredPageRooms ??= new Set<string>();
  return data.desiredPageRooms;
};

/**
 * Serve socket.io for server-to-client messaging
 */
export class SocketIoService {
  crowi: Crowi;

  guestClients: Set<string>;

  io: Server;

  adminNamespace: Namespace;

  constructor(crowi: Crowi) {
    this.crowi = crowi;
    this.guestClients = new Set();
  }

  get isInitialized(): boolean {
    return this.io != null;
  }

  // Since the Order is important, attachServer() should be async
  async attachServer(server) {
    this.io = new Server(server, {
      serveClient: false,
      // Allow non-Socket.IO WebSocket upgrade requests (e.g. /yjs/) to pass through
      // without being destroyed by engine.io's default timeout handler
      destroyUpgrade: false,
    });

    // create namespace for admin
    this.adminNamespace = this.io.of('/admin');

    // setup middlewares
    // !!CAUTION!! -- ORDER IS IMPORTANT
    await this.setupSessionMiddleware();
    await this.setupLoginRequiredMiddleware();
    await this.setupAdminRequiredMiddleware();
    await this.setupCheckConnectionLimitsMiddleware();

    await this.setupStoreGuestIdEventHandler();

    await this.setupLoginedUserRoomsJoinOnConnection();
    await this.setupDefaultSocketJoinRoomsEventHandler();
    await this.setupDefaultSocketLeaveRoomsEventHandler();
  }

  getDefaultSocket() {
    if (this.io == null) {
      throw new Error('Http server has not attached yet.');
    }
    return this.io.sockets;
  }

  getAdminSocket() {
    if (this.io == null) {
      throw new Error('Http server has not attached yet.');
    }

    return this.adminNamespace;
  }

  /**
   * use passport session
   * @see https://socket.io/docs/v4/middlewares/#compatibility-with-express-middleware
   */
  setupSessionMiddleware(): void {
    this.io.engine.use(expressSession(this.crowi.sessionConfig));
    this.io.engine.use(passport.initialize());
    this.io.engine.use(passport.session());
  }

  /**
   * use loginRequired middleware
   */
  setupLoginRequiredMiddleware() {
    const loginRequired = loginRequiredFactory(
      this.crowi,
      true,
      (req, res, next) => {
        next(new Error('Login is required to connect.'));
      },
    );

    // convert Connect/Express middleware to Socket.io middleware
    this.io.use((socket, next) => {
      loginRequired(socket.request as any, {} as any, next as any);
    });
  }

  /**
   * use adminRequired middleware
   */
  setupAdminRequiredMiddleware() {
    const adminRequired = adminRequiredFactory(this.crowi, (req, res, next) => {
      next(new Error('Admin priviledge is required to connect.'));
    });

    // convert Connect/Express middleware to Socket.io middleware
    this.getAdminSocket().use((socket, next) => {
      adminRequired(socket.request as any, {} as any, next as any);
    });
  }

  /**
   * use checkConnectionLimits middleware
   */
  setupCheckConnectionLimitsMiddleware() {
    this.getAdminSocket().use(this.checkConnectionLimitsForAdmin.bind(this));
    this.getDefaultSocket().use(this.checkConnectionLimitsForGuest.bind(this));
    this.getDefaultSocket().use(this.checkConnectionLimits.bind(this));
  }

  setupStoreGuestIdEventHandler() {
    this.io.on('connection', (socket) => {
      if ((socket.request as RequestWithUser).user == null) {
        this.guestClients.add(socket.id);

        socket.on('disconnect', () => {
          this.guestClients.delete(socket.id);
        });
      }
    });
  }

  setupLoginedUserRoomsJoinOnConnection() {
    this.io.on('connection', (socket) => {
      const user = (socket.request as RequestWithUser).user;
      if (user == null) {
        logger.debug('Socket io: An anonymous user has connected');
        return;
      }
      socket.join(getRoomNameWithId(RoomPrefix.USER, user._id));
    });
  }

  setupDefaultSocketJoinRoomsEventHandler() {
    this.io.on('connection', (socket) => {
      // set event handlers for joining rooms
      socket.on(SocketEventName.JoinPage, async (payload) => {
        // Joining page:<id> makes this socket a recipient of that page's update
        // broadcasts, so authorize the viewer before joining.
        const user = (socket.request as RequestWithUser).user;
        const Page = mongoose.model<PageDocument, PageModel>('Page');

        const pageId = payload?.pageId;
        if (pageId == null) {
          return;
        }
        const roomName = getRoomNameWithId(RoomPrefix.PAGE, pageId);

        // The ACL check is async, so a leave:page can arrive while it is pending.
        // Track the rooms this socket still wants and only join if the intent
        // survived the await, so a leave wins over a still-pending join (which
        // would otherwise leave the socket in a stale room).
        const desiredRooms = getDesiredPageRooms(socket);
        desiredRooms.add(roomName);

        try {
          if (await Page.isAccessiblePageByViewer(pageId, user)) {
            if (desiredRooms.has(roomName)) {
              socket.join(roomName);
            }
          }
        } catch (err) {
          logger.warn(
            { err },
            'Failed to authorize a join:page request; refusing to join',
          );
        }
      });
    });
  }

  setupDefaultSocketLeaveRoomsEventHandler() {
    this.io.on('connection', (socket) => {
      socket.on(SocketEventName.LeavePage, (payload) => {
        const pageId = payload?.pageId;
        if (pageId == null) {
          return;
        }
        const roomName = getRoomNameWithId(RoomPrefix.PAGE, pageId);
        // Clear the intent first so a join:page still awaiting its ACL check
        // does not join after this leave.
        getDesiredPageRooms(socket).delete(roomName);
        socket.leave(roomName);
      });
    });
  }

  async checkConnectionLimitsForAdmin(socket, next) {
    const namespaceName = socket.nsp.name;

    if (namespaceName === '/admin') {
      const clients = await this.getAdminSocket().fetchSockets();
      const clientsCount = clients.length;

      logger.debug({ clientsCount }, "Current count of clients for '/admin'");

      const limit = configManager.getConfig(
        's2cMessagingPubsub:connectionsLimitForAdmin',
      );
      if (limit <= clientsCount) {
        const msg = `The connection was refused because the current count of clients for '/admin' is ${clientsCount} and exceeds the limit`;
        logger.warn(msg);
        next(new Error(msg));
        return;
      }
    }

    next();
  }

  async checkConnectionLimitsForGuest(socket, next) {
    if (socket.request.user == null) {
      const clientsCount = this.guestClients.size;

      logger.debug({ clientsCount }, 'Current count of clients for guests');

      const limit = configManager.getConfig(
        's2cMessagingPubsub:connectionsLimitForGuest',
      );
      if (limit <= clientsCount) {
        const msg = `The connection was refused because the current count of clients for guests is ${clientsCount} and exceeds the limit`;
        logger.warn(msg);
        next(new Error(msg));
        return;
      }
    }

    next();
  }

  /**
   * @see https://socket.io/docs/server-api/#socket-client
   */
  async checkConnectionLimits(socket, next) {
    // exclude admin
    const namespaceName = socket.nsp.name;
    if (namespaceName === '/admin') {
      next();
    }

    const clients = await this.getDefaultSocket().fetchSockets();
    const clientsCount = clients.length;

    logger.debug({ clientsCount }, "Current count of clients for '/'");

    const limit = configManager.getConfig(
      's2cMessagingPubsub:connectionsLimit',
    );
    if (limit <= clientsCount) {
      const msg = `The connection was refused because the current count of clients for '/' is ${clientsCount} and exceeds the limit`;
      logger.warn(msg);
      next(new Error(msg));
      return;
    }

    next();
  }
}
