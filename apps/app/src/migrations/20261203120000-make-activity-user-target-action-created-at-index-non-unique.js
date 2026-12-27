import loggerFactory from '~/utils/logger';

const logger = loggerFactory(
  'growi:migrate:make-activity-user-target-action-created-at-index-non-unique',
);

const COLLECTION = 'activities';
const INDEX_NAME = 'user_1_target_1_action_1_createdAt_1';
const KEY = { user: 1, target: 1, action: 1, createdAt: 1 };

async function collectionExists(db) {
  const items = await db
    .listCollections({ name: COLLECTION }, { nameOnly: true })
    .toArray();
  return items.length > 0;
}

// indexes() throws when the collection does not exist; check collectionExists first
async function findIndex(db) {
  const indexes = await db.collection(COLLECTION).indexes();
  return indexes.find((index) => index.name === INDEX_NAME);
}

// Rows are never read, changed or deleted. createIndex with the same name but
// different options throws rather than being a no-op, so the variant being
// replaced is dropped first.
export async function up(db) {
  logger.info('Apply migration');

  const existing = (await collectionExists(db))
    ? await findIndex(db)
    : undefined;
  if (existing?.unique === true) {
    await db.collection(COLLECTION).dropIndex(INDEX_NAME);
  }

  // createIndex creates the collection if absent and is a no-op when the same
  // non-unique index already exists.
  await db.collection(COLLECTION).createIndex(KEY, { name: INDEX_NAME });
}

// Deletes no rows. When rows written after up share all four key values, the
// unique build fails and leaves the compound index absent until the duplicates
// are resolved and down (or up) is run again.
export async function down(db) {
  logger.info('Rollback migration');

  if (!(await collectionExists(db))) {
    return;
  }

  const existing = await findIndex(db);
  if (existing != null && existing.unique !== true) {
    await db.collection(COLLECTION).dropIndex(INDEX_NAME);
  }

  await db
    .collection(COLLECTION)
    .createIndex(KEY, { name: INDEX_NAME, unique: true });
}
