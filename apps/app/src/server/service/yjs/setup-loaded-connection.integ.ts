import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { YDocStatus } from '@growi/core/dist/consts';
import type { Server } from 'socket.io';
import { mock } from 'vitest-mock-extended';
import WebSocket, { WebSocketServer } from 'ws';
import { WebsocketProvider } from 'y-websocket';
import { docs, setPersistence } from 'y-websocket/bin/utils';
import * as Y from 'yjs';

import { createMongoDBPersistence } from './create-mongodb-persistence';
import type { MongodbPersistence } from './extended/mongodb-persistence';
import { setupLoadedConnection } from './setup-loaded-connection';

const BODY = 'the page body';

describe('setupLoadedConnection', () => {
  const mdb = mock<MongodbPersistence>();
  const clients: WebsocketProvider[] = [];
  let server: http.Server;
  let wss: WebSocketServer;
  let serverUrl: string;

  beforeAll(async () => {
    const io = mock<Server>();
    io.in.mockReturnValue(mock<ReturnType<Server['in']>>());

    // loading the document takes a while, as it does with a real database
    const persistence = createMongoDBPersistence(
      mdb,
      io,
      async (_mdb, doc) => {
        await sleep(100);
        doc.getText('codemirror').insert(0, BODY);
      },
      async () => YDocStatus.NEW,
    );
    setPersistence(persistence);

    server = http.createServer();
    wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (request, socket, head) => {
      wss.handleUpgrade(request, socket, head, (ws) => {
        const docName = (request.url ?? '').split('/').pop() ?? '';
        setupLoadedConnection(ws, request, docName);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    serverUrl = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/yjs`;
  });

  beforeEach(() => {
    mdb.getYDoc.mockImplementation(async () => new Y.Doc());
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const client of clients.splice(0)) {
      client.destroy();
    }
    await vi.waitFor(() => expect(docs.size).toBe(0));
  });

  afterAll(() => {
    setPersistence(null);
    wss.close();
    server.close();
  });

  const connect = (docName: string) => {
    const doc = new Y.Doc();
    const client = new WebsocketProvider(serverUrl, docName, doc, {
      WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
      disableBc: true,
    });
    clients.push(client);
    const textAtSync = new Promise<string>((resolve) => {
      client.once('sync', () => resolve(doc.getText('codemirror').toString()));
    });
    return { client, textAtSync };
  };

  it('tells a client it is synced only after the page body has reached it', async () => {
    const first = connect('page-1');
    const second = connect('page-1');

    expect(await first.textAtSync).toBe(BODY);
    expect(await second.textAtSync).toBe(BODY);
  });

  it('keeps serving the others when a client leaves during the loading', async () => {
    const leaving = connect('page-2');
    await vi.waitFor(() => expect(leaving.client.wsconnected).toBe(true));
    const staying = connect('page-2');
    await vi.waitFor(() => expect(staying.client.wsconnected).toBe(true));
    leaving.client.destroy();

    expect(await staying.textAtSync).toBe(BODY);
  });

  const connectRaw = async (docName: string) => {
    const ws = new WebSocket(`${serverUrl}/${docName}`);
    const received: number[][] = [];
    ws.on('message', (data: Buffer) => received.push([...data]));
    await once(ws, 'open');
    return { ws, received };
  };

  it('keeps sending something while a load outlasts the client timeout', async () => {
    let finishLoading = () => {};
    mdb.getYDoc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishLoading = () => resolve(new Y.Doc());
        }),
    );
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { ws, received } = await connectRaw('page-3');

    // y-websocket gives up after 30 seconds of silence
    await vi.advanceTimersByTimeAsync(29_000);
    await sleep(50);
    expect(received).toContainEqual([1, 1, 0]);

    finishLoading();
    await sleep(200);
    received.length = 0;
    await vi.advanceTimersByTimeAsync(29_000);
    await sleep(50);
    expect(received).not.toContainEqual([1, 1, 0]);

    vi.useRealTimers();
    ws.close();
  });

  it('does not tell a client it is synced when the loading fails, and closes it only after a while', async () => {
    mdb.getYDoc.mockRejectedValueOnce(new Error('database is down'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { ws, received } = await connectRaw('page-4');
    const closed = once(ws, 'close');

    // closing at once would make the client retry many times a second
    await sleep(200);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();

    const [code] = await closed;
    expect(code).toBe(1011);
    expect(received).toEqual([]);
    // the next connection loads the document again
    expect(await connect('page-4').textAtSync).toBe(BODY);
  });
});
