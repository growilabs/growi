import mongoose from 'mongoose';

const COLLECTIONS = ['usergrouprelations', 'externalusergrouprelations'];

const indexesByName = async (collection: string) => {
  const indexes = await mongoose.connection.collection(collection).indexes();
  return new Map(indexes.map((index) => [index.name, index]));
};

// Runs in the exclusive project: it drops whole relation collections, which
// other integration test files use for their group fixtures.
describe('add-related-user-index-to-user-group-relations', () => {
  let migrate: typeof import('./20261207110000-add-related-user-index-to-user-group-relations');

  beforeAll(async () => {
    migrate = await import(
      './20261207110000-add-related-user-index-to-user-group-relations'
    );
  });

  beforeEach(async () => {
    // The template database has already run every migration
    await Promise.all(
      COLLECTIONS.map((collection) =>
        mongoose.connection.db?.dropCollection(collection).catch(() => {}),
      ),
    );
  });

  it.each(COLLECTIONS)('indexes %s by relatedUser', async (collection) => {
    await migrate.up(mongoose.connection.db);

    const byName = await indexesByName(collection);
    expect([...byName.keys()].filter((name) => name !== '_id_')).toEqual([
      'relatedUser_1',
    ]);
    expect(byName.get('relatedUser_1')?.key).toEqual({ relatedUser: 1 });
  });

  it('is a no-op when run again', async () => {
    await migrate.up(mongoose.connection.db);
    const before = await Promise.all(COLLECTIONS.map(indexesByName));

    await migrate.up(mongoose.connection.db);

    expect(await Promise.all(COLLECTIONS.map(indexesByName))).toEqual(before);
  });

  describe('down', () => {
    it('removes the indexes it created', async () => {
      await migrate.up(mongoose.connection.db);

      await migrate.down(mongoose.connection.db);

      for (const collection of COLLECTIONS) {
        // biome-ignore lint/performance/noAwaitInLoops: two collections
        expect([...(await indexesByName(collection)).keys()]).toEqual(['_id_']);
      }
    });

    it('does not fail when the collections do not exist', async () => {
      await expect(
        migrate.down(mongoose.connection.db),
      ).resolves.toBeUndefined();
    });
  });
});
