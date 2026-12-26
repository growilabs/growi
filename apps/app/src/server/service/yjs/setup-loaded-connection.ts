import type { IncomingMessage } from 'node:http';
import type { RawData, WebSocket } from 'ws';
import { docs, getYDoc, setupWSConnection } from 'y-websocket/bin/utils';

import loggerFactory from '~/utils/logger';

const logger = loggerFactory('growi:service:yjs:setup-loaded-connection');

// y-websocket reconnects when it has heard nothing for 30 seconds
const KEEP_ALIVE_INTERVAL_MS = 10_000;
// an awareness message (type 1) carrying an update (1 byte) of no clients (0)
const EMPTY_AWARENESS_MESSAGE = new Uint8Array([1, 1, 0]);
// The client retries 100ms after a connection which had opened is closed
const LOAD_FAILURE_CLOSE_DELAY_MS = 5_000;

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

  // Without this, a load longer than the client's timeout would never complete:
  // each reconnection discards the document and starts loading it again
  const keepAlive = setInterval(() => {
    if (ws.readyState === ws.OPEN) ws.send(EMPTY_AWARENESS_MESSAGE);
  }, KEEP_ALIVE_INTERVAL_MS);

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
    ws.off('message', keep);
    const closing = setTimeout(
      () => ws.close(1011),
      LOAD_FAILURE_CLOSE_DELAY_MS,
    );
    ws.once('close', () => clearTimeout(closing));
    return;
  } finally {
    clearInterval(keepAlive);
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
