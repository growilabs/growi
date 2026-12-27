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

  const holdNextLoading = () => {
    let finishLoading = () => {};
    mdb.getYDoc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishLoading = () => resolve(new Y.Doc());
        }),
    );
    return () => finishLoading();
  };

  const updateInserting = (text: string) => {
    const doc = new Y.Doc();
    doc.getText('codemirror').insert(0, text);
    return Y.encodeStateAsUpdate(doc);
  };

  const storedText = () => {
    const doc = new Y.Doc();
    for (const [, update] of mdb.storeUpdate.mock.calls) {
      Y.applyUpdate(doc, update);
    }
    return doc.getText('codemirror').toString();
  };

  describe('when a client leaves during the loading', () => {
    /** Types, shows its cursor, and closes the tab before the document is loaded */
    const typeAndLeave = async (docName: string, text: string) => {
      const { ws } = await connectRaw(docName);
      const update = updateInserting(text);
      ws.send(new Uint8Array([0, 2, update.length, ...update]));
      // awareness (1): one client (1), its id (7), clock (1), and state
      const state = Buffer.from(JSON.stringify({ name: 'left' }));
      const awareness = [1, 7, 1, state.length, ...state];
      ws.send(new Uint8Array([1, awareness.length, ...awareness]));
      ws.close();
      await once(ws, 'close');
    };

    it('keeps what it typed', async () => {
      const finishLoading = holdNextLoading();
      await typeAndLeave('page-5', 'typed;');

      finishLoading();

      await vi.waitFor(() => expect(storedText()).toContain('typed;'));
      expect(storedText()).toContain(BODY);
      await vi.waitFor(() => expect(docs.size).toBe(0));
    });

    it('hands what it typed to the others, does not show it as present, and loads only once', async () => {
      const finishLoading = holdNextLoading();
      await typeAndLeave('page-6', 'typed;');
      const { client, textAtSync } = connect('page-6');
      await vi.waitFor(() => expect(client.wsconnected).toBe(true));

      finishLoading();

      expect(await textAtSync).toContain(BODY);
      await vi.waitFor(() =>
        expect(client.doc.getText('codemirror').toString()).toContain('typed;'),
      );
      expect([...client.awareness.getStates().values()]).not.toContainEqual({
        name: 'left',
      });
      expect(mdb.getYDoc).toHaveBeenCalledTimes(1);
    });
  });

  it('does not load the document again for those who left without typing', async () => {
    const finishLoading = holdNextLoading();
    for (let i = 0; i < 3; i++) {
      const { ws } = await connectRaw('page-8');
      ws.close();
      await once(ws, 'close');
    }

    finishLoading();

    await vi.waitFor(() => expect(docs.size).toBe(0));
    await sleep(200);
    expect(mdb.getYDoc).toHaveBeenCalledTimes(1);
    expect(docs.size).toBe(0);
  });

  it('answers the sync requests repeated during the loading only once', async () => {
    const finishLoading = holdNextLoading();
    const { ws, received } = await connectRaw('page-7');
    // sync request (0, 0) carrying a state vector (1 byte) of nothing (0)
    for (let i = 0; i < 5; i++) ws.send(new Uint8Array([0, 0, 1, 0]));

    finishLoading();

    const answers = () => received.filter((m) => m[0] === 0 && m[1] === 1);
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    await sleep(50);
    expect(answers()).toHaveLength(1);
    ws.close();
  });

  it('keeps sending something while a load outlasts the client timeout', async () => {
    const finishLoading = holdNextLoading();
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
