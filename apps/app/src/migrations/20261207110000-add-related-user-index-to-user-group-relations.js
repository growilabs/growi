import loggerFactory from '~/utils/logger';

const logger = loggerFactory(
  'growi:migrate:add-related-user-index-to-user-group-relations',
);

// findAllUserGroupIdsRelatedToUser looks relations up by relatedUser on most
// page views; without this index each lookup scans the whole collection.
const COLLECTIONS = ['usergrouprelations', 'externalusergrouprelations'];
const INDEX = { key: { relatedUser: 1 }, options: { name: 'relatedUser_1' } };

// createIndex is a no-op for an index that already exists with the same name
// and options, and creates the collection when it does not exist.
export async function up(db) {
  logger.info('Apply migration');

  for (const name of COLLECTIONS) {
    await db.collection(name).createIndex(INDEX.key, INDEX.options);
  }
}

export async function down(db) {
  logger.info('Rollback migration');

  for (const name of COLLECTIONS) {
    // indexExists() throws when the collection does not exist
    const items = await db
      .listCollections({ name }, { nameOnly: true })
      .toArray();
    if (items.length === 0) {
      continue;
    }

    const collection = db.collection(name);
    if (await collection.indexExists(INDEX.options.name)) {
      await collection.dropIndex(INDEX.options.name);
    }
  }
}
