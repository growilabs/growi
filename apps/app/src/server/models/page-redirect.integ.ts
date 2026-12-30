import mongoose from 'mongoose';

import { chunk } from '~/utils/array-utils';
import { prisma } from '~/utils/prisma';

import { FROM_PATHS_CHUNK_SIZE } from './page-redirect';

const mocks = vi.hoisted(() => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('~/utils/logger', () => ({ default: () => mocks.logger }));

describe('PageRedirect', () => {
  beforeEach(async () => {
    // clear collection
    await prisma.pageredirects.deleteMany({});
    mocks.logger.warn.mockClear();
  });

  /** A rename chain /p0 -> /p1 -> ... -> /p{length}. */
  const insertChain = async (length: number): Promise<void> => {
    await prisma.pageredirects.createMany({
      data: Array.from({ length }, (_, i) => ({
        fromPath: `/p${i}`,
        toPath: `/p${i + 1}`,
      })),
    });
  };

  // A spy on the delegate cannot see calls made inside a model extension, but a
  // `query` extension on a client of the test's own sees every aggregation it sends,
  // and shares no state with other tests the way a database-wide profiler would.
  const withAggregationCount = () => {
    let aggregations = 0;
    const client = prisma.$extends({
      query: {
        pageredirects: {
          aggregateRaw({ args, query }) {
            aggregations += 1;
            return query(args);
          },
        },
      },
    });
    return { client, aggregations: () => aggregations };
  };

  // Duplicate fromPaths can only be staged below the Prisma client, with the
  // unique index dropped first. Restored as migration
  // 20261204120000-add-unique-index-to-pageredirects builds it.
  const rawCollection = () => mongoose.connection.collection('pageredirects');
  const restoreIndexes = async (): Promise<void> => {
    await rawCollection().createIndex(
      { fromPath: 1 },
      { name: 'fromPath_1', unique: true },
    );
  };

  // Without MONGO_URI no migration runs, so the index is built here, before any test
  // that depends on fromPath being unique.
  beforeAll(restoreIndexes);

  describe('.removePageRedirectsByToPath (duplicate fromPath)', () => {
    test('shoud remove only the document pointing at the path, not its duplicate', async () => {
      // Same reachable state as the batch static's duplicate case: two documents
      // share a fromPath, each pointing somewhere different. Unlinking one target
      // must not take the other redirect with it.
      // setup:
      await prisma.pageredirects.create({
        data: { fromPath: '/dup', toPath: '/first' },
      });
      await rawCollection().dropIndexes();
      try {
        await rawCollection().insertOne({
          fromPath: '/dup',
          toPath: '/second',
        });

        // when:
        await prisma.pageredirects.removePageRedirectsByToPath('/first');

        // then:
        const left = await prisma.pageredirects.findMany({
          where: { fromPath: '/dup' },
        });
        expect(left).toHaveLength(1);
        expect(left[0].toPath).toEqual('/second');
      } finally {
        await rawCollection().deleteMany({ fromPath: '/dup' });
        await restoreIndexes();
      }
    });
  });

  describe('.retrieveFromPathsRedirectingTo', () => {
    test('shoud collect every fromPath whose chain reaches the path, at any depth', async () => {
      // setup: /p0 -> /p1 -> /p2 -> /p3, plus one unrelated redirect
      await insertChain(3);
      await prisma.pageredirects.createMany({
        data: [{ fromPath: '/other', toPath: '/elsewhere' }],
      });

      // when:
      const fromPaths =
        await prisma.pageredirects.retrieveFromPathsRedirectingTo('/p3');

      // then: the direct hop and both upstream ones, and nothing else
      expect([...fromPaths].sort()).toEqual(['/p0', '/p1', '/p2']);
    });

    test('shoud return an empty array when nothing redirects to the path', async () => {
      // setup:
      await insertChain(3);

      // when / then:
      expect(
        await prisma.pageredirects.retrieveFromPathsRedirectingTo('/p0'),
      ).toEqual([]);
    });

    test('shoud stop walking back at the depth cap it is given', async () => {
      // setup: /p0 -> ... -> /p5
      await insertChain(5);

      // when: the matched hop contributes /p4, then the walk back adds depth 0 and
      // depth 1 — the cap is inclusive, as on the forward static
      const fromPaths =
        await prisma.pageredirects.retrieveFromPathsRedirectingTo('/p5', 1);

      // then: /p1 and /p0 are past the cap
      expect([...fromPaths].sort()).toEqual(['/p2', '/p3', '/p4']);
    });

    test('shoud walk back to the real start when given no depth cap', async () => {
      // setup:
      await insertChain(5);

      // when / then:
      expect(
        (await prisma.pageredirects.retrieveFromPathsRedirectingTo('/p5'))
          .length,
      ).toEqual(5);
    });
  });

  describe('.removePageRedirectsByToPath', () => {
    test('works fine', async () => {
      // setup:
      await prisma.pageredirects.createMany({
        data: [
          { fromPath: '/org/path1', toPath: '/path1' },
          { fromPath: '/org/path2', toPath: '/path2' },
          { fromPath: '/org/path3', toPath: '/path3' },
          { fromPath: '/org/path33', toPath: '/org/path333' },
          { fromPath: '/org/path333', toPath: '/path3' },
        ],
      });
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path1' },
        }),
      ).not.toBeNull();
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path2' },
        }),
      ).not.toBeNull();
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path3' },
        }),
      ).not.toBeNull();
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path33' },
        }),
      ).not.toBeNull();
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path333' },
        }),
      ).not.toBeNull();

      // when:
      // remove all documents that have { toPath: '/path/3' }
      await prisma.pageredirects.removePageRedirectsByToPath('/path3');

      // then:
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path1' },
        }),
      ).not.toBeNull();
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path2' },
        }),
      ).not.toBeNull();
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path3' },
        }),
      ).toBeNull();
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path33' },
        }),
      ).toBeNull();
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path333' },
        }),
      ).toBeNull();
    });
  });

  describe('.deleteRedirectsCreatedByMove', () => {
    const fromPaths = async (): Promise<string[]> =>
      (await prisma.pageredirects.findMany({ select: { fromPath: true } }))
        .map((r) => r.fromPath)
        .sort();

    test('deletes only redirects mapping the moved tree onto the same place under the destination', async () => {
      await prisma.pageredirects.createMany({
        data: [
          { fromPath: '/a', toPath: '/b' },
          { fromPath: '/a/child', toPath: '/b/child' },
          { fromPath: '/a/child/grand', toPath: '/b/child/grand' },
          { fromPath: '/a/old', toPath: '/x' },
          { fromPath: '/a/legacy', toPath: '/b/other' },
          { fromPath: '/a/sub', toPath: '/b' },
          { fromPath: '/ab', toPath: '/bb' },
          { fromPath: '/ab/child', toPath: '/b/child' },
          { fromPath: '/x/a', toPath: '/b' },
        ],
      });

      const result = await prisma.pageredirects.deleteRedirectsCreatedByMove({
        fromPath: '/a',
        toPath: '/b',
      });

      expect(result.count).toBe(3);
      expect(await fromPaths()).toEqual([
        '/a/legacy',
        '/a/old',
        '/a/sub',
        '/ab',
        '/ab/child',
        '/x/a',
      ]);
    });

    test('keeps a redirect from the source path itself that points elsewhere', async () => {
      await prisma.pageredirects.createMany({
        data: [
          { fromPath: '/a', toPath: '/elsewhere' },
          { fromPath: '/a/child', toPath: '/b/child' },
        ],
      });

      const result = await prisma.pageredirects.deleteRedirectsCreatedByMove({
        fromPath: '/a',
        toPath: '/b',
      });

      expect(result.count).toBe(1);
      expect(await fromPaths()).toEqual(['/a']);
    });

    test('pairs a destination with a trailing slash the way a rename builds child targets', async () => {
      await prisma.pageredirects.createMany({
        data: [
          { fromPath: '/a', toPath: '/b/' },
          { fromPath: '/a/child', toPath: '/b//child' },
          { fromPath: '/a/other', toPath: '/b/other' },
        ],
      });

      const result = await prisma.pageredirects.deleteRedirectsCreatedByMove({
        fromPath: '/a',
        toPath: '/b/',
      });

      expect(result.count).toBe(2);
      expect(await fromPaths()).toEqual(['/a/other']);
    });

    test('treats regex metacharacters and non-ASCII whitespace in both paths literally', async () => {
      const from = '/a.b (1)　x';
      const to = '/移動先 [仮]　y';
      await prisma.pageredirects.createMany({
        data: [
          { fromPath: from, toPath: to },
          { fromPath: `${from}/子`, toPath: `${to}/子` },
          { fromPath: '/aXb (1)　x', toPath: to },
          { fromPath: '/aXb (1)　x/子', toPath: `${to}/子` },
          { fromPath: `${from}/別`, toPath: '/移動先 X　y/別' },
        ],
      });

      const result = await prisma.pageredirects.deleteRedirectsCreatedByMove({
        fromPath: from,
        toPath: to,
      });

      expect(result.count).toBe(2);
      expect(await fromPaths()).toEqual(
        [`${from}/別`, '/aXb (1)　x', '/aXb (1)　x/子'].sort(),
      );
    });

    test('handles tens of thousands of redirects under long Japanese paths, leaving unrelated ones', async () => {
      const longName = (label: string): string =>
        `${label}（${'長い日本語のページ名で一件ごとの大きさを増やす'.repeat(6)}）`;
      const from = `/${longName('移動元')}`;
      const to = `/${longName('移動先')}`;
      const createdCount = 25_000;
      const created = [
        { fromPath: from, toPath: to },
        ...Array.from({ length: createdCount }, (_, i) => ({
          fromPath: `${from}/子ページ-${i}`,
          toPath: `${to}/子ページ-${i}`,
        })),
      ];
      const unrelated = [
        ...Array.from({ length: 300 }, (_, i) => ({
          fromPath: `${from}/以前の移動-${i}`,
          toPath: `/別の場所-${i}`,
        })),
        ...Array.from({ length: 300 }, (_, i) => ({
          fromPath: `${from}X/子ページ-${i}`,
          toPath: `${to}/子ページ-${i}-X`,
        })),
      ];
      const fixture = [...created, ...unrelated];
      for (let i = 0; i < fixture.length; i += 5000) {
        // biome-ignore lint/performance/noAwaitInLoops: sequential fixture inserts keep each command small
        await prisma.pageredirects.createMany({
          data: fixture.slice(i, i + 5000),
        });
      }
      const unrelatedFromPaths = unrelated.map((r) => r.fromPath).sort();

      const result = await prisma.pageredirects.deleteRedirectsCreatedByMove({
        fromPath: from,
        toPath: to,
      });

      expect(result.count).toBe(created.length);
      expect(await fromPaths()).toEqual(unrelatedFromPaths);

      const again = await prisma.pageredirects.deleteRedirectsCreatedByMove({
        fromPath: from,
        toPath: to,
      });

      expect(again.count).toBe(0);
      expect(await fromPaths()).toEqual(unrelatedFromPaths);
    }, 300_000);

    test('deletes nothing when no redirect matches', async () => {
      await prisma.pageredirects.createMany({
        data: [{ fromPath: '/keep', toPath: '/t' }],
      });

      const result = await prisma.pageredirects.deleteRedirectsCreatedByMove({
        fromPath: '/none',
        toPath: '/t',
      });

      expect(result.count).toBe(0);
      expect(await prisma.pageredirects.count()).toBe(1);
    });
  });

  describe('.createManyIgnoringDuplicates', () => {
    test('creates every document when there is no collision', async () => {
      // when:
      await prisma.pageredirects.createManyIgnoringDuplicates([
        { fromPath: '/org/path1', toPath: '/path1' },
        { fromPath: '/org/path2', toPath: '/path2' },
      ]);

      // then:
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path1' },
        }),
      ).not.toBeNull();
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path2' },
        }),
      ).not.toBeNull();
    });

    test('keeps the existing document and inserts the rest when a fromPath collides', async () => {
      // setup:
      await prisma.pageredirects.createMany({
        data: [{ fromPath: '/org/path1', toPath: '/original-target' }],
      });

      // when:
      // '/org/path1' collides with the existing document above
      await prisma.pageredirects.createManyIgnoringDuplicates([
        { fromPath: '/org/path1', toPath: '/conflicting-target' },
        { fromPath: '/org/path2', toPath: '/path2' },
      ]);

      // then:
      // the pre-existing document is untouched, and the non-colliding one is created
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path1' },
        }),
      ).toMatchObject({ toPath: '/original-target' });
      expect(
        await prisma.pageredirects.count({ where: { fromPath: '/org/path1' } }),
      ).toBe(1);
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/org/path2' },
        }),
      ).not.toBeNull();
    });
  });

  describe('.retrievePageRedirectEndpoints', () => {
    test('shoud return null when data is not found', async () => {
      // setup:
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/path1' },
        }),
      ).toBeNull();

      // when:
      // retrieve
      const endpoints =
        await prisma.pageredirects.retrievePageRedirectEndpoints('/path1');

      // then:
      expect(endpoints).toBeNull();
    });

    test('shoud return IPageRedirectEnds (start and end is the same)', async () => {
      // setup:
      await prisma.pageredirects.createMany({
        data: [{ fromPath: '/path1', toPath: '/path2' }],
      });
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/path1' },
        }),
      ).not.toBeNull();

      // when:
      // retrieve
      const endpoints =
        await prisma.pageredirects.retrievePageRedirectEndpoints('/path1');

      // then:
      expect(endpoints).not.toBeNull();
      expect(endpoints?.start).not.toBeNull();
      expect(endpoints?.start.fromPath).toEqual('/path1');
      expect(endpoints?.start.toPath).toEqual('/path2');
      expect(endpoints?.end).not.toBeNull();
      expect(endpoints?.end.fromPath).toEqual('/path1');
      expect(endpoints?.end.toPath).toEqual('/path2');
    });

    test('shoud return IPageRedirectEnds', async () => {
      // setup:
      await prisma.pageredirects.createMany({
        data: [
          { fromPath: '/path1', toPath: '/path2' },
          { fromPath: '/path2', toPath: '/path3' },
          { fromPath: '/path3', toPath: '/path4' },
        ],
      });
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/path1' },
        }),
      ).not.toBeNull();
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/path2' },
        }),
      ).not.toBeNull();
      expect(
        await prisma.pageredirects.findFirst({
          where: { fromPath: '/path3' },
        }),
      ).not.toBeNull();

      // when:
      // retrieve
      const endpoints =
        await prisma.pageredirects.retrievePageRedirectEndpoints('/path1');

      // then:
      expect(endpoints).not.toBeNull();
      expect(endpoints?.start).not.toBeNull();
      expect(endpoints?.start.fromPath).toEqual('/path1');
      expect(endpoints?.start.toPath).toEqual('/path2');
      expect(endpoints?.end).not.toBeNull();
      expect(endpoints?.end.fromPath).toEqual('/path3');
      expect(endpoints?.end.toPath).toEqual('/path4');
    });

    test('shoud follow a chain of any length, since page view must not 404 on a long one', async () => {
      // This static backs the page-view route: capping it would turn a page that
      // was renamed many times into a not-found for its old URL.
      // setup:
      await insertChain(60);

      // when:
      const endpoints =
        await prisma.pageredirects.retrievePageRedirectEndpoints('/p0');

      // then:
      expect(endpoints?.end.toPath).toEqual('/p60');
    });
  });

  describe('.retrievePageRedirectEndpointsBatch', () => {
    test('shoud resolve every requested fromPath to its own chain endpoint', async () => {
      // setup:
      await prisma.pageredirects.createMany({
        data: [
          { fromPath: '/path1', toPath: '/path2' },
          { fromPath: '/path2', toPath: '/path3' },
          { fromPath: '/other1', toPath: '/other2' },
          { fromPath: '/unrequested', toPath: '/nowhere' },
        ],
      });

      // when:
      const endpointsByFromPath =
        await prisma.pageredirects.retrievePageRedirectEndpointsBatch([
          '/path1',
          '/other1',
        ]);

      // then:
      expect(endpointsByFromPath.size).toEqual(2);
      expect(endpointsByFromPath.get('/path1')?.start.fromPath).toEqual(
        '/path1',
      );
      expect(endpointsByFromPath.get('/path1')?.end.toPath).toEqual('/path3');
      expect(endpointsByFromPath.get('/other1')?.end.toPath).toEqual('/other2');
      expect(endpointsByFromPath.has('/unrequested')).toBe(false);
    });

    test('shoud omit a fromPath that has no redirect', async () => {
      // setup:
      await prisma.pageredirects.createMany({
        data: [{ fromPath: '/path1', toPath: '/path2' }],
      });

      // when:
      const endpointsByFromPath =
        await prisma.pageredirects.retrievePageRedirectEndpointsBatch([
          '/path1',
          '/never-existed',
        ]);

      // then:
      expect(endpointsByFromPath.size).toEqual(1);
      expect(endpointsByFromPath.has('/never-existed')).toBe(false);
    });

    test('shoud resolve every fromPath of a set larger than one chunk', async () => {
      // setup:
      // /first and /last converge on /shared -> /end and must start in
      // different chunks (asserted below)
      const fillerCount = FROM_PATHS_CHUNK_SIZE + 1;
      const fillerFromPaths = Array.from(
        { length: fillerCount },
        (_, i) => `/filler${i}`,
      );
      await prisma.pageredirects.createMany({
        data: [
          { fromPath: '/first', toPath: '/shared' },
          { fromPath: '/last', toPath: '/shared' },
          { fromPath: '/shared', toPath: '/end' },
          ...fillerFromPaths.map((fromPath, i) => ({
            fromPath,
            toPath: `/filler-target${i}`,
          })),
        ],
      });

      const requestedFromPaths = ['/first', ...fillerFromPaths, '/last'];
      const chunkIndexOf = (fromPath: string) =>
        chunk(requestedFromPaths, FROM_PATHS_CHUNK_SIZE).findIndex((c) =>
          c.includes(fromPath),
        );
      expect(chunkIndexOf('/first')).not.toEqual(chunkIndexOf('/last'));

      // when:
      const { client, aggregations } = withAggregationCount();
      const endpointsByFromPath =
        await client.pageredirects.retrievePageRedirectEndpointsBatch(
          requestedFromPaths,
        );

      // then:
      expect(aggregations()).toEqual(2);
      expect(endpointsByFromPath.get('/first')?.end.toPath).toEqual('/end');
      expect(endpointsByFromPath.get('/last')?.end.toPath).toEqual('/end');
      expect(endpointsByFromPath.get('/filler0')?.end.toPath).toEqual(
        '/filler-target0',
      );
      expect(
        endpointsByFromPath.get(`/filler${fillerCount - 1}`)?.end.toPath,
      ).toEqual(`/filler-target${fillerCount - 1}`);
    });

    test('shoud not spend extra aggregations on a fromPath requested repeatedly', async () => {
      // setup:
      await prisma.pageredirects.createMany({
        data: [{ fromPath: '/path1', toPath: '/path2' }],
      });
      const repeatedFromPaths = Array.from(
        { length: FROM_PATHS_CHUNK_SIZE + 1 },
        () => '/path1',
      );

      // when:
      const { client, aggregations } = withAggregationCount();
      const endpointsByFromPath =
        await client.pageredirects.retrievePageRedirectEndpointsBatch(
          repeatedFromPaths,
        );

      // then:
      expect(aggregations()).toEqual(1);
      expect(endpointsByFromPath.size).toEqual(1);
      expect(endpointsByFromPath.get('/path1')?.end.toPath).toEqual('/path2');
    });

    test('shoud stop following a chain at the depth cap it is given', async () => {
      // setup:
      // uncapped, the walk would reach /p60
      await insertChain(60);

      // when:
      const endpointsByFromPath =
        await prisma.pageredirects.retrievePageRedirectEndpointsBatch(
          ['/p0'],
          50,
        );

      // then:
      // depth 0 is the /p1 hop, so maxDepth 50 ends the walk at /p51 -> /p52
      expect(endpointsByFromPath.get('/p0')?.end.toPath).toEqual('/p52');
    });

    test('shoud follow a chain to its real end when given no depth cap', async () => {
      // A cap is a caller's cost decision, so the default must not silently
      // shorten a chain for callers that did not ask for one.
      // setup:
      await insertChain(60);

      // when:
      const endpointsByFromPath =
        await prisma.pageredirects.retrievePageRedirectEndpointsBatch(['/p0']);

      // then:
      expect(endpointsByFromPath.get('/p0')?.end.toPath).toEqual('/p60');
    });

    test('shoud use the first of two documents sharing a fromPath, and warn', async () => {
      // Reachable where the unique index build failed over duplicates left by the
      // 2022 data migration: MongoDB refuses such a build and the app keeps
      // running, so which document wins must not depend on aggregation order.
      // setup:
      await rawCollection().dropIndexes();
      try {
        await rawCollection().insertMany([
          { fromPath: '/dup', toPath: '/first' },
          { fromPath: '/dup', toPath: '/second' },
        ]);

        // when:
        const endpointsByFromPath =
          await prisma.pageredirects.retrievePageRedirectEndpointsBatch([
            '/dup',
          ]);

        // then:
        expect(endpointsByFromPath.get('/dup')?.end.toPath).toEqual('/first');
        expect(mocks.logger.warn).toHaveBeenCalledWith(
          expect.stringContaining('/dup'),
        );
      } finally {
        await rawCollection().deleteMany({ fromPath: '/dup' });
        await restoreIndexes();
      }
    });

    test('shoud return an empty map for an empty input', async () => {
      // when:
      const endpointsByFromPath =
        await prisma.pageredirects.retrievePageRedirectEndpointsBatch([]);

      // then:
      expect(endpointsByFromPath.size).toEqual(0);
    });
  });
});
