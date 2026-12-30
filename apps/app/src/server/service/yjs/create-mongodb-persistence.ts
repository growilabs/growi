import { YDocStatus } from '@growi/core/dist/consts';
import type { Server } from 'socket.io';
import type { WSSharedDoc, YWebsocketPersistence } from 'y-websocket/bin/utils';
import * as Y from 'yjs';

import { SocketEventName } from '~/interfaces/websocket';
import {
  getRoomNameWithId,
  RoomPrefix,
} from '~/server/service/socket-io/helper';
import loggerFactory from '~/utils/logger';

import type { MongodbPersistence } from './extended/mongodb-persistence';
import type { syncYDoc as syncYDocType } from './sync-ydoc';

const logger = loggerFactory('growi:service:yjs:create-mongodb-persistence');

type GetYDocStatus = (pageId: string) => Promise<YDocStatus>;

/**
 * Creates a y-websocket compatible persistence layer backed by MongoDB.
 *
 * The load started by bindState is exposed as `ydoc.whenInitialized`, so that
 * connections can wait for it (see setup-loaded-connection.ts).
 *
 * bindState also handles:
 * - sync-on-load (syncYDoc) after persisted state is applied
 * - awareness event bridge to Socket.IO rooms
 */
export const createMongoDBPersistence = (
  mdb: MongodbPersistence,
  io: Server,
  syncYDoc: typeof syncYDocType,
  getYDocStatus: GetYDocStatus,
): YWebsocketPersistence => {
  const persistence: YWebsocketPersistence = {
    provider: mdb,
    bindState: (docName: string, ydoc: WSSharedDoc) => {
      ydoc.whenInitialized = loadDocument(docName, ydoc);
      return ydoc.whenInitialized;
    },
    writeState: async (docName: string) => {
      logger.debug({ docName }, 'writeState');
      // flush document on close to have the smallest possible database
      await mdb.flushDocument(docName);
    },
  };

  const loadDocument = async (docName: string, ydoc: WSSharedDoc) => {
    logger.debug({ docName }, 'bindState');

    const persistedYdoc = await mdb.getYDoc(docName);

    // get the state vector so we can just store the diffs between client and server
    const persistedStateVector = Y.encodeStateVector(persistedYdoc);
    const diff = Y.encodeStateAsUpdate(ydoc, persistedStateVector);

    // store the new data in db (if there is any: empty update is an array of 0s)
    if (diff.some((b) => b !== 0)) {
      mdb.storeUpdate(docName, diff);
      mdb.setTypedMeta(docName, 'updatedAt', Date.now());
    }

    // send the persisted data to clients
    Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(persistedYdoc));

    // cleanup some memory
    persistedYdoc.destroy();

    // sync with the latest revision after persisted state is applied
    const ydocStatus = await getYDocStatus(docName);
    const syncing = syncYDoc(mdb, ydoc, { ydocStatus });

    // store updates of the document in db
    ydoc.on('update', (update: Uint8Array) => {
      mdb.storeUpdate(docName, update);
      mdb.setTypedMeta(docName, 'updatedAt', Date.now());
    });

    // register awareness event bridge to Socket.IO rooms
    // Only emit when the awareness state size actually changes (cursor moves
    // and other updates fire frequently but don't change the user count)
    let lastEmittedSize = -1;
    ydoc.awareness.on('update', async () => {
      const pageId = docName;
      const awarenessStateSize = ydoc.awareness.getStates().size;

      if (awarenessStateSize !== lastEmittedSize) {
        lastEmittedSize = awarenessStateSize;
        io.in(getRoomNameWithId(RoomPrefix.PAGE, pageId)).emit(
          SocketEventName.YjsAwarenessStateSizeUpdated,
          awarenessStateSize,
        );
      }

      // emit draft status when last user leaves
      if (awarenessStateSize === 0) {
        const status = await getYDocStatus(pageId);
        const hasYdocsNewerThanLatestRevision =
          status === YDocStatus.DRAFT || status === YDocStatus.ISOLATED;

        io.in(getRoomNameWithId(RoomPrefix.PAGE, pageId)).emit(
          SocketEventName.YjsHasYdocsNewerThanLatestRevisionUpdated,
          hasYdocsNewerThanLatestRevision,
        );
      }
    });

    // awaited only now, so that the listener above stores what it writes
    await syncing;
  };

  return persistence;
};
