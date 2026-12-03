import type { Db } from 'mongodb';
import { ObjectId } from 'mongodb';
import mongoose from 'mongoose';

const COLLECTION = 'activities';
const INDEX_NAME = 'user_1_target_1_action_1_createdAt_1';
const KEY_ENTRIES = [
  ['user', 1],
  ['target', 1],
  ['action', 1],
  ['createdAt', 1],
];

// A database of this suite's own (see .kiro/specs/activity-log/design.md:
// migration の統合テスト).
const testDbName = () =>
  `${mongoose.connection.db?.databaseName}_activity_index_migration`;

const buildRow = (overrides: Record<string, unknown> = {}) => ({
  _id: new ObjectId(),
  user: new ObjectId(),
  target: new ObjectId(),
  targetModel: 'Page',
  action: 'PAGE_UPDATE',
  ip: '10.0.0.1',
  endpoint: '/_api/v3/page',
  snapshot: { username: 'operator' },
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  ...overrides,
});

describe('make-activity-user-target-action-created-at-index-non-unique', () => {
  let db: Db;
  let migrate: typeof import('./20261203120000-make-activity-user-target-action-created-at-index-non-unique');

  const activities = () => db.collection(COLLECTION);

  const indexesNamed = async () =>
    (await activities().indexes()).filter((index) => index.name === INDEX_NAME);

  const createUniqueIndex = () =>
    activities().createIndex(Object.fromEntries(KEY_ENTRIES), {
      name: INDEX_NAME,
      unique: true,
    });

  const collectionExists = async () =>
    (
      await db
        .listCollections({ name: COLLECTION }, { nameOnly: true })
        .toArray()
    ).length > 0;

  beforeAll(async () => {
    migrate = await import(
      './20261203120000-make-activity-user-target-action-created-at-index-non-unique'
    );
    db = mongoose.connection.getClient().db(testDbName());
  });

  beforeEach(async () => {
    await db.dropDatabase();
  });

  afterAll(async () => {
    await db.dropDatabase();
  });

  describe('up', () => {
    it('replaces the unique index with a non-unique one of the same name and key order', async () => {
      await createUniqueIndex();

      await migrate.up(db);

      const indexes = await indexesNamed();
      expect(indexes).toHaveLength(1);
      expect(Object.entries(indexes[0].key)).toEqual(KEY_ENTRIES);
      expect(indexes[0].unique).not.toBe(true);
    });

    it('leaves every existing row exactly as it was', async () => {
      await createUniqueIndex();
      await activities().insertMany([
        buildRow(),
        buildRow({ action: 'PAGE_CREATE', target: undefined }),
        buildRow({ createdAt: new Date('2026-11-30T12:34:56.789Z') }),
      ]);
      const before = await activities().find().sort({ _id: 1 }).toArray();

      await migrate.up(db);

      expect(await activities().find().sort({ _id: 1 }).toArray()).toEqual(
        before,
      );
    });

    it('lets two rows share user, target, action and createdAt once run over a unique index', async () => {
      await createUniqueIndex();
      const first = buildRow();
      const second = buildRow({
        user: first.user,
        target: first.target,
        action: first.action,
        createdAt: first.createdAt,
      });

      await migrate.up(db);
      await activities().insertMany([first, second]);

      expect(
        await activities().countDocuments({
          _id: { $in: [first._id, second._id] },
        }),
      ).toBe(2);
    });

    it('leaves the indexes unchanged when run again', async () => {
      await createUniqueIndex();
      await migrate.up(db);
      const before = await activities().indexes();

      await migrate.up(db);

      expect(await activities().indexes()).toEqual(before);
    });

    it.each([
      [
        'the collection has no such index',
        () => db.createCollection(COLLECTION),
      ],
      ['the collection does not exist', async () => {}],
    ])('creates the non-unique index when %s', async (_, arrange) => {
      await arrange();

      await migrate.up(db);

      const indexes = await indexesNamed();
      expect(indexes).toHaveLength(1);
      expect(Object.entries(indexes[0].key)).toEqual(KEY_ENTRIES);
      expect(indexes[0].unique).not.toBe(true);
    });
  });

  describe('down', () => {
    it('restores the unique index', async () => {
      await migrate.up(db);

      await migrate.down(db);

      const indexes = await indexesNamed();
      expect(indexes).toHaveLength(1);
      expect(Object.entries(indexes[0].key)).toEqual(KEY_ENTRIES);
      expect(indexes[0].unique).toBe(true);
    });

    it('fails without deleting rows when two rows share all four key values', async () => {
      await migrate.up(db);
      const first = buildRow();
      const second = buildRow({
        user: first.user,
        target: first.target,
        action: first.action,
        createdAt: first.createdAt,
      });
      await activities().insertMany([first, second]);

      await expect(migrate.down(db)).rejects.toMatchObject({ code: 11000 });

      expect(await activities().countDocuments()).toBe(2);
    });

    it('does nothing when the collection does not exist', async () => {
      await expect(migrate.down(db)).resolves.toBeUndefined();

      expect(await collectionExists()).toBe(false);
    });
  });
});
