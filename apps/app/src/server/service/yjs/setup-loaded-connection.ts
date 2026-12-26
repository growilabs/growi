import type { IncomingMessage } from 'node:http';
import type { RawData, WebSocket } from 'ws';
import { docs, getYDoc, setupWSConnection } from 'y-websocket/bin/utils';

import loggerFactory from '~/utils/logger';

const logger = loggerFactory('growi:service:yjs:setup-loaded-connection');

/**
 * setupWSConnection answers a sync request with whatever the document holds at
 * that moment, without waiting for persistence.bindState. A client would then
 * regard an empty document as in sync, and saving it would erase the page body.
 * So attach the connection only after the document has been loaded.
 */
export const setupLoadedConnection = async (
  ws: WebSocket,
  request: IncomingMessage,
  docName: string,
): Promise<void> => {
  // the client starts syncing as soon as the socket opens: keep its messages
  const received: RawData[] = [];
  const keep = (data: RawData) => received.push(data);
  ws.binaryType = 'arraybuffer';
  ws.on('message', keep);

  let doc = getYDoc(docName);
  try {
    await doc.whenInitialized;
    // the document can be discarded while waiting, when its last connection closes
    while (docs.get(docName) !== doc) {
      doc = getYDoc(docName);
      await doc.whenInitialized;
    }
  } catch (err) {
    logger.error({ docName, err }, 'Failed to load the Yjs document');
    // discard it so that the next connection loads it again
    if (docs.get(docName) === doc) {
      docs.delete(docName);
      doc.destroy();
    }
    ws.close(1011);
    return;
  }

  ws.off('message', keep);
  setupWSConnection(ws, request, { docName });

  // closed while waiting: emit 'close' again so that y-websocket releases it
  if (ws.readyState !== ws.OPEN) {
    ws.emit('close');
    return;
  }

  for (const data of received) {
    ws.emit('message', data);
  }
};
