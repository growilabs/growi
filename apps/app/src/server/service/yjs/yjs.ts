import type http from 'node:http';
import { YDocStatus, YJS_WEBSOCKET_BASE_PATH } from '@growi/core/dist/consts';
import mongoose from 'mongoose';
import type { Server } from 'socket.io';
import { type WebSocket, WebSocketServer } from 'ws';
import type { WSSharedDoc } from 'y-websocket/bin/utils';
import { docs, setPersistence } from 'y-websocket/bin/utils';

import type { SessionConfig } from '~/interfaces/session-config';
import type { SyncLatestRevisionBody } from '~/interfaces/yjs';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import { normalizeLatestRevisionIfBroken } from '../revision/normalize-latest-revision-if-broken';
import { createIndexes } from './create-indexes';
import { createMongoDBPersistence } from './create-mongodb-persistence';
import { MongodbPersistence } from './extended/mongodb-persistence';
import { guardSocket } from './guard-socket';
import { setupLoadedConnection } from './setup-loaded-connection';
import { syncYDoc } from './sync-ydoc';
import { createUpgradeHandler } from './upgrade-handler';

const MONGODB_PERSISTENCE_COLLECTION_NAME = 'yjs-writings';
const MONGODB_PERSISTENCE_FLUSH_SIZE = 100;
const YJS_PATH_PREFIX = `${YJS_WEBSOCKET_BASE_PATH}/`;

const logger = loggerFactory('growi:service:yjs');

export interface IYjsService {
  getYDocStatus(pageId: string): Promise<YDocStatus>;
  syncWithTheLatestRevisionForce(
    pageId: string,
    editingMarkdownLength?: number,
  ): Promise<SyncLatestRevisionBody>;
  getCurrentYdoc(pageId: string): WSSharedDoc | undefined;
  getConnectionCount(pageId: string): number;
}

class YjsService implements IYjsService {
  private mdb: MongodbPersistence;

  /** Includes the connections still waiting for their document to be loaded */
  private readonly openConnections = new Map<WebSocket, { pageId: string }>();

  constructor(
    httpServer: http.Server,
    io: Server,
    sessionConfig: SessionConfig,
  ) {
    const mdb = new MongodbPersistence(
      {
        // TODO: Required upgrading mongoose and unifying the versions of mongodb to omit 'as any'
        client: mongoose.connection.getClient() as any,
        db: mongoose.connection.db as any,
      },
      {
        collectionName: MONGODB_PERSISTENCE_COLLECTION_NAME,
        flushSize: MONGODB_PERSISTENCE_FLUSH_SIZE,
      },
    );
    this.mdb = mdb;

    // create indexes
    createIndexes(MONGODB_PERSISTENCE_COLLECTION_NAME);

    // setup y-websocket persistence (includes awareness bridge and sync-on-load)
    const persistence = createMongoDBPersistence(mdb, io, syncYDoc, (pageId) =>
      this.getYDocStatus(pageId),
    );
    setPersistence(persistence);

    // setup WebSocket server
    const wss = new WebSocketServer({ noServer: true });
    const handleUpgrade = createUpgradeHandler(sessionConfig);

    httpServer.on('upgrade', async (request, socket, head) => {
      const url = request.url ?? '';

      // Only handle /yjs/ paths; let Socket.IO and others pass through
      if (!url.startsWith(YJS_PATH_PREFIX)) {
        return;
      }

      // Guard the socket against being closed by other upgrade handlers
      // (e.g. Next.js's NextCustomServer.upgradeHandler) that run synchronously
      // after this async handler yields at the first await.
      const guard = guardSocket(socket);

      try {
        const result = await handleUpgrade(request, socket, head);

        // Restore original socket methods now that all synchronous
        // upgrade handlers have finished
        guard.restore();

        if (!result.authorized) {
          // rejectUpgrade already wrote the HTTP error response but
          // socket.destroy() was a no-op during the guard; clean up now
          socket.destroy();
          return;
        }

        wss.handleUpgrade(result.request, socket, head, (ws) => {
          wss.emit('connection', ws, result.request);
          this.openConnections.set(ws, { pageId: result.pageId });
          ws.once('close', () => this.openConnections.delete(ws));
          setupLoadedConnection(ws, result.request, result.pageId).then(
            (isLoaded) => {
              // no one can edit through it, though it stays open for a while
              if (!isLoaded) this.openConnections.delete(ws);
            },
          );
        });
      } catch (err) {
        guard.restore();

        logger.error({ url, err }, 'Yjs upgrade handler failed unexpectedly');
        if (socket.writable) {
          socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
        }
        socket.destroy();
      }
    });

    logger.info('YjsService initialized with y-websocket');
  }

  public async getYDocStatus(pageId: string): Promise<YDocStatus> {
    const dumpLog = (status: YDocStatus, args?: { [key: string]: unknown }) => {
      logger.debug(
        args ?? {},
        `getYDocStatus('${pageId}') detected '${status}'`,
      );
    };

    // Normalize the latest revision which was borken by the migration script '20211227060705-revision-path-to-page-id-schema-migration--fixed-7549.js' provided by v6.1.0 - v7.0.15
    await normalizeLatestRevisionIfBroken(pageId);

    // get the latest revision createdAt
    const result = await prisma.revisions.findFirst({
      where: { pageId },
      select: { createdAt: true },
      orderBy: { createdAt: 'desc' },
    });

    if (result == null) {
      dumpLog(YDocStatus.ISOLATED, { result });
      return YDocStatus.ISOLATED;
    }

    // count yjs-writings documents with updatedAt > latestRevision.updatedAt
    const ydocUpdatedAt = await this.mdb.getTypedMeta(pageId, 'updatedAt');

    if (ydocUpdatedAt == null) {
      dumpLog(YDocStatus.NEW);
      return YDocStatus.NEW;
    }

    const { createdAt } = result;
    const lastRevisionCreatedAt = createdAt.getTime();

    if (lastRevisionCreatedAt < ydocUpdatedAt) {
      dumpLog(YDocStatus.DRAFT, { lastRevisionCreatedAt, ydocUpdatedAt });
      return YDocStatus.DRAFT;
    }

    if (lastRevisionCreatedAt === ydocUpdatedAt) {
      dumpLog(YDocStatus.SYNCED, { lastRevisionCreatedAt, ydocUpdatedAt });
      return YDocStatus.SYNCED;
    }

    dumpLog(YDocStatus.OUTDATED, { lastRevisionCreatedAt, ydocUpdatedAt });
    return YDocStatus.OUTDATED;
  }

  public async syncWithTheLatestRevisionForce(
    pageId: string,
    editingMarkdownLength?: number,
  ): Promise<SyncLatestRevisionBody> {
    const doc = docs.get(pageId);

    if (doc == null) {
      return { synced: false };
    }

    const ytextLength = doc.getText('codemirror').length;
    await syncYDoc(this.mdb, doc, true);

    return {
      synced: true,
      isYjsDataBroken:
        editingMarkdownLength != null
          ? editingMarkdownLength !== ytextLength
          : undefined,
    };
  }

  public getCurrentYdoc(pageId: string): WSSharedDoc | undefined {
    return docs.get(pageId);
  }

  public getConnectionCount(pageId: string): number {
    return [...this.openConnections.values()].filter(
      (connection) => connection.pageId === pageId,
    ).length;
  }
}

let _instance: YjsService;

export const initializeYjsService = (
  httpServer: http.Server,
  io: Server,
  sessionConfig: SessionConfig,
): void => {
  if (_instance != null) {
    throw new Error('YjsService is already initialized');
  }

  _instance = new YjsService(httpServer, io, sessionConfig);
};

export const getYjsService = (): YjsService => {
  if (_instance == null) {
    throw new Error('YjsService is not initialized yet');
  }

  return _instance;
};
