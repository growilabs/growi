import type { Db } from 'mongodb';
import mongoose from 'mongoose';

const COLLECTION = 'pageredirects';

const mocks = vi.hoisted(() => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('~/utils/logger', () => ({ default: () => mocks.logger }));

describe('add-unique-index-to-pageredirects', () => {
  let migrate: typeof import('./20261204120000-add-unique-index-to-pageredirects');
  // A database of this test's own, empty: the database each test file gets is cloned from
  // a template that has already run this migration, so it holds the index from the start.
  let db: Db;

  const indexesByName = async () => {
    const indexes = await db.collection(COLLECTION).indexes();
    return new Map(indexes.map((index) => [index.name, index]));
  };

  beforeAll(async () => {
    migrate = await import(
      './20261204120000-add-unique-index-to-pageredirects'
    );
    db = mongoose.connection
      .getClient()
      .db(`${mongoose.connection.name}_pageredirects_migration`);
  });

  beforeEach(async () => {
    await db.dropDatabase();
    mocks.logger.warn.mockClear();
  });

  afterAll(async () => {
    await db.dropDatabase();
  });

  it('makes fromPath unique', async () => {
    await migrate.up(db);

    expect((await indexesByName()).get('fromPath_1')).toMatchObject({
      key: { fromPath: 1 },
      unique: true,
    });
    await db.collection(COLLECTION).insertOne({ fromPath: '/a', toPath: '/b' });
    await expect(
      db.collection(COLLECTION).insertOne({ fromPath: '/a', toPath: '/c' }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('leaves the index Mongoose built in place', async () => {
    // As Mongoose 6's autoIndex stored it in existing databases
    await db
      .collection(COLLECTION)
      .createIndex(
        { fromPath: 1 },
        { name: 'fromPath_1', unique: true, background: true },
      );
    const before = await indexesByName();

    await migrate.up(db);

    expect(await indexesByName()).toEqual(before);
  });

  it('is a no-op when run again', async () => {
    await migrate.up(db);
    const before = await indexesByName();

    await migrate.up(db);

    expect(await indexesByName()).toEqual(before);
  });

  // Mongoose's autoIndex logged the same failure and let the app boot.
  it('warns and leaves the documents alone when fromPath already has duplicates', async () => {
    const documents = [
      { fromPath: '/dup', toPath: '/first' },
      { fromPath: '/dup', toPath: '/second' },
    ];
    await db
      .collection(COLLECTION)
      .insertMany(documents.map((document) => ({ ...document })));

    await expect(migrate.up(db)).resolves.toBeUndefined();
    expect(mocks.logger.warn).toHaveBeenCalledOnce();

    expect((await indexesByName()).has('fromPath_1')).toBe(false);
    const stored = await db
      .collection(COLLECTION)
      .find({}, { projection: { _id: 0 } })
      .sort({ toPath: 1 })
      .toArray();
    expect(stored).toEqual(documents);
  });

  // The index predates this migration, so rolling it back must not remove it.
  it('keeps the index on down', async () => {
    await migrate.up(db);

    await migrate.down();

    expect((await indexesByName()).has('fromPath_1')).toBe(true);
  });
});
