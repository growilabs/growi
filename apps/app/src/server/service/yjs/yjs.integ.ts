import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { YDocStatus } from '@growi/core/dist/consts';
import { Types } from 'mongoose';
import type { Server } from 'socket.io';
import { mock } from 'vitest-mock-extended';
import WebSocket from 'ws';
import type { WSSharedDoc } from 'y-websocket/bin/utils';
import { docs, getYDoc, setupWSConnection } from 'y-websocket/bin/utils';

import { prisma } from '~/utils/prisma';

import type { MongodbPersistence } from './extended/mongodb-persistence';
import type { IYjsService } from './yjs';
import { getYjsService, initializeYjsService } from './yjs';

vi.mock('y-websocket/bin/utils', () => {
  const docs = new Map();
  return {
    docs,
    setPersistence: vi.fn(),
    setupWSConnection: vi.fn(),
    getYDoc: vi.fn(),
    setContentInitializor: vi.fn(),
  };
});

vi.mock('../revision/normalize-latest-revision-if-broken', () => ({
  normalizeLatestRevisionIfBroken: vi.fn(),
}));

vi.mock('./upgrade-handler', () => ({
  createUpgradeHandler: () => async (request: http.IncomingMessage) => ({
    authorized: true,
    request,
    pageId: request.url?.split('/').pop(),
  }),
}));

const ObjectId = Types.ObjectId;

const getPrivateMdbInstance = (yjsService: IYjsService): MongodbPersistence => {
  // biome-ignore lint/complexity/useLiteralKeys: ignore
  return yjsService['mdb'];
};

describe('YjsService', () => {
  const httpServer = http.createServer();

  beforeAll(() => {
    const ioMock = mock<Server>();
    const sessionConfig = {
      rolling: true,
      secret: 'test-secret',
      resave: false,
      saveUninitialized: true,
      cookie: { maxAge: 86400000 },
      genid: () => 'test-session-id',
    };

    // initialize
    initializeYjsService(httpServer, ioMock, sessionConfig);
  });

  afterAll(async () => {
    const yjsService = getYjsService();
    const privateMdb = getPrivateMdbInstance(yjsService);
    try {
      await privateMdb.flushDB();
    } catch (error) {
      // Ignore errors that can occur due to async index creation:
      // - 26: NamespaceNotFound (collection not yet created)
      // - 276: IndexBuildAborted (cleanup during index creation)
      const code = (error as { code?: number }).code;
      if (code !== 26 && code !== 276) {
        throw error;
      }
    }
  });

  describe('getYDocStatus()', () => {
    afterEach(async () => {
      await prisma.revisions.deleteMany();
    });

    it('returns ISOLATED when neither revisions nor YDocs exists', async () => {
      // arrange
      const yjsService = getYjsService();

      const pageId = new ObjectId();

      // act
      const result = await yjsService.getYDocStatus(pageId.toString());

      // assert
      expect(result).toBe(YDocStatus.ISOLATED);
    });

    it('returns ISOLATED when no revisions exist', async () => {
      // arrange
      const yjsService = getYjsService();

      const pageId = new ObjectId();

      const privateMdb = getPrivateMdbInstance(yjsService);
      await privateMdb.setTypedMeta(pageId.toString(), 'updatedAt', 1000);

      // act
      const result = await yjsService.getYDocStatus(pageId.toString());

      // assert
      expect(result).toBe(YDocStatus.ISOLATED);
    });

    it('returns NEW when no YDocs exist', async () => {
      // arrange
      const yjsService = getYjsService();

      const pageId = new ObjectId();

      await prisma.revisions.create({
        data: { pageId: pageId.toString(), body: '' },
      });

      // act
      const result = await yjsService.getYDocStatus(pageId.toString());

      // assert
      expect(result).toBe(YDocStatus.NEW);
    });

    it('returns DRAFT when the newer YDocs exist', async () => {
      // arrange
      const yjsService = getYjsService();

      const pageId = new ObjectId();

      await prisma.revisions.create({
        data: { pageId: pageId.toString(), body: '' },
      });

      const privateMdb = getPrivateMdbInstance(yjsService);
      await privateMdb.setTypedMeta(
        pageId.toString(),
        'updatedAt',
        new Date(2034, 1, 1).getTime(),
      );

      // act
      const result = await yjsService.getYDocStatus(pageId.toString());

      // assert
      expect(result).toBe(YDocStatus.DRAFT);
    });

    it('returns SYNCED', async () => {
      // arrange
      const yjsService = getYjsService();

      const pageId = new ObjectId();

      await prisma.revisions.create({
        data: {
          pageId: pageId.toString(),
          body: '',
          createdAt: new Date(2025, 1, 1),
        },
      });

      const privateMdb = getPrivateMdbInstance(yjsService);
      await privateMdb.setTypedMeta(
        pageId.toString(),
        'updatedAt',
        new Date(2025, 1, 1).getTime(),
      );

      // act
      const result = await yjsService.getYDocStatus(pageId.toString());

      // assert
      expect(result).toBe(YDocStatus.SYNCED);
    });

    it('returns OUTDATED when the latest revision is newer than meta data', async () => {
      // arrange
      const yjsService = getYjsService();

      const pageId = new ObjectId();

      await prisma.revisions.create({
        data: { pageId: pageId.toString(), body: '' },
      });

      const privateMdb = getPrivateMdbInstance(yjsService);
      await privateMdb.setTypedMeta(
        pageId.toString(),
        'updatedAt',
        new Date(2024, 1, 1).getTime(),
      );

      // act
      const result = await yjsService.getYDocStatus(pageId.toString());

      // assert
      expect(result).toBe(YDocStatus.OUTDATED);
    });
  });

  describe('getConnectionCount()', () => {
    let finishLoading = () => {};
    let failLoading = () => {};
    const clients: WebSocket[] = [];

    const connect = async (pageId: string) => {
      const { port } = httpServer.address() as AddressInfo;
      const client = new WebSocket(`ws://127.0.0.1:${port}/yjs/${pageId}`);
      clients.push(client);
      await once(client, 'open');
      return client;
    };

    beforeEach(async () => {
      const whenInitialized = new Promise<void>((resolve, reject) => {
        finishLoading = resolve;
        failLoading = () => reject(new Error('database is down'));
      });
      vi.mocked(getYDoc).mockImplementation((pageId) => {
        const existing = docs.get(pageId);
        if (existing != null) return existing;
        const doc = mock<WSSharedDoc>();
        doc.whenInitialized = whenInitialized;
        docs.set(pageId, doc);
        return doc;
      });
      httpServer.listen(0, '127.0.0.1');
      await once(httpServer, 'listening');
    });

    afterEach(async () => {
      for (const client of clients.splice(0)) client.terminate();
      finishLoading();
      httpServer.close();
      await once(httpServer, 'close');
      docs.clear();
    });

    it('returns 0 when nobody has connected', () => {
      expect(
        getYjsService().getConnectionCount(new ObjectId().toString()),
      ).toBe(0);
    });

    it('counts the connections of the given page while its document is loading, and after that', async () => {
      const pageId = new ObjectId().toString();
      const otherPageId = new ObjectId().toString();
      const count = () => getYjsService().getConnectionCount(pageId);

      const client1 = await connect(pageId);
      const client2 = await connect(pageId);
      await connect(otherPageId);
      expect(count()).toBe(2);

      finishLoading();
      await vi.waitFor(() => expect(setupWSConnection).toHaveBeenCalled());
      expect(count()).toBe(2);

      client1.close();
      client2.close();
      await vi.waitFor(() => expect(count()).toBe(0));
      expect(getYjsService().getConnectionCount(otherPageId)).toBe(1);
    });

    it('does not count a connection whose document failed to load', async () => {
      const pageId = new ObjectId().toString();
      const client = await connect(pageId);
      expect(getYjsService().getConnectionCount(pageId)).toBe(1);

      failLoading();

      await vi.waitFor(() =>
        expect(getYjsService().getConnectionCount(pageId)).toBe(0),
      );
      // it is closed later, so that the client does not retry at once
      expect(client.readyState).toBe(WebSocket.OPEN);
    });
  });
});
