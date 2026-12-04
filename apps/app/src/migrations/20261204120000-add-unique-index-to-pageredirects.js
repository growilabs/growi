import loggerFactory from '~/utils/logger';

const logger = loggerFactory('growi:migrate:add-unique-index-to-pageredirects');

const COLLECTION = 'pageredirects';
const MONGO_DUPLICATE_KEY_ERROR_CODE = 11000;

// Mongoose's autoIndex built this index on connect until the PageRedirect schema was
// removed. createIndex is a no-op where it already exists, including Mongoose's copy,
// which only adds `background: true`.
export async function up(db) {
  logger.info('Apply migration');

  try {
    await db
      .collection(COLLECTION)
      .createIndex({ fromPath: 1 }, { name: 'fromPath_1', unique: true });
  } catch (err) {
    if (err?.code !== MONGO_DUPLICATE_KEY_ERROR_CODE) {
      throw err;
    }
    // As under Mongoose's autoIndex: keep running on the duplicates the reads already
    // tolerate, rather than blocking startup or choosing which redirect to delete.
    logger.warn(
      `${COLLECTION} holds duplicate fromPath values, so its unique index was not built`,
      err,
    );
  }
}

// The index predates this migration, so rolling it back leaves the index in place.
export async function down() {
  logger.info('Rollback migration');
}
