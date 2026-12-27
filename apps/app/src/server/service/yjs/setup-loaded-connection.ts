import type { IncomingMessage } from 'node:http';
import { setImmediate as yieldToOthers } from 'node:timers/promises';
import type { WebSocket } from 'ws';
import { docs, getYDoc, setupWSConnection } from 'y-websocket/bin/utils';

import loggerFactory from '~/utils/logger';

const logger = loggerFactory('growi:service:yjs:setup-loaded-connection');

// y-websocket reconnects when it has heard nothing for 30 seconds
const KEEP_ALIVE_INTERVAL_MS = 10_000;
// an awareness message (type 1) carrying an update (1 byte) of no clients (0)
const EMPTY_AWARENESS_MESSAGE = new Uint8Array([1, 1, 0]);
// The client retries 100ms after a connection which had opened is closed
const LOAD_FAILURE_CLOSE_DELAY_MS = 5_000;

// The first bytes of a y-websocket message
const isSyncMessage = (message: ArrayBuffer): boolean =>
  new Uint8Array(message)[0] === 0;
const isSyncRequest = (message: ArrayBuffer): boolean =>
  isSyncMessage(message) && new Uint8Array(message)[1] === 0;
/** What the user typed */
const isUpdate = (message: ArrayBuffer): boolean =>
  isSyncMessage(message) && !isSyncRequest(message);

/**
 * Attach a connection to its document once the document has been loaded.
 * See "Document Manager" in the collaborative-editor design.md for why.
 *
 * @returns false if the document could not be loaded, true otherwise
 */
export const setupLoadedConnection = async (
  ws: WebSocket,
  request: IncomingMessage,
  docName: string,
): Promise<boolean> => {
  // the client starts syncing as soon as the socket opens: keep its messages
  let received: ArrayBuffer[] = [];
  const keep = (message: ArrayBuffer) => {
    // the client repeats its request, and each one is answered with the whole body
    if (isSyncRequest(message)) {
      received = received.filter((m) => !isSyncRequest(m));
    }
    received.push(message);
  };
  ws.binaryType = 'arraybuffer';
  ws.on('message', keep);

  const keepAlive = setInterval(() => {
    if (ws.readyState === ws.OPEN) ws.send(EMPTY_AWARENESS_MESSAGE);
  }, KEEP_ALIVE_INTERVAL_MS);

  let doc = getYDoc(docName);
  try {
    await doc.whenInitialized;
    // Releasing the only attached connection discards the document, so let those
    // which stay attach first
    if (ws.readyState !== ws.OPEN) await yieldToOthers();
    // the document can be discarded while waiting, when its last connection closes
    while (docs.get(docName) !== doc) {
      const isLeaving = ws.readyState !== ws.OPEN;
      if (isLeaving && !received.some(isUpdate)) return true;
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
    return false;
  } finally {
    clearInterval(keepAlive);
  }

  ws.off('message', keep);
  setupWSConnection(ws, request, { docName });

  if (ws.readyState === ws.OPEN) {
    for (const message of received) {
      ws.emit('message', message);
    }
    return true;
  }

  // Closed while waiting. Keep what the user typed, but not the awareness, which
  // would show someone who has left. Then emit 'close' again so that y-websocket
  // releases the connection.
  for (const message of received.filter(isUpdate)) {
    ws.emit('message', message);
  }
  ws.emit('close');
  return true;
};
