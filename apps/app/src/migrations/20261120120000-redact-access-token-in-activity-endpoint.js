import { redactAccessTokenFromEndpoint } from '~/server/util/redact-access-token-from-endpoint';
import loggerFactory from '~/utils/logger';

const logger = loggerFactory(
  'growi:migrate:redact-access-token-in-activity-endpoint',
);

const ACTIVITIES = 'activities';
const BATCH_SIZE = 1000;

/**
 * Read one batch of activities whose endpoint has a query string, in `_id`
 * order after `lastId`. The `_id` hint keeps the planner off `endpoint_1`
 * (see research.md's "migration は素の driver で…" Decision).
 *
 * @param {import('mongodb').Collection} collection
 * @param {import('mongodb').ObjectId | null} lastId
 * @returns {import('mongodb').FindCursor}
 */
export function findRedactionBatch(collection, lastId) {
  const filter = {
    ...(lastId != null ? { _id: { $gt: lastId } } : {}),
    endpoint: { $regex: '\\?' },
  };
  return collection
    .find(filter)
    .sort({ _id: 1 })
    .hint({ _id: 1 })
    .project({ endpoint: 1 })
    .limit(BATCH_SIZE);
}

/**
 * Redact access_token values left in `activities.endpoint` by builds that
 * persisted req.originalUrl verbatim. Only documents whose value changes are
 * written, so re-running after an interruption only finishes the rest.
 */
export async function up(db) {
  logger.info('Apply migration');

  const collection = db.collection(ACTIVITIES);
  let lastId = null;
  let totalModified = 0;

  for (;;) {
    const batch = await findRedactionBatch(collection, lastId).toArray();
    if (batch.length === 0) break;

    const operations = batch
      .map(({ _id, endpoint }) => ({
        _id,
        endpoint,
        redacted: redactAccessTokenFromEndpoint(endpoint),
      }))
      .filter(({ endpoint, redacted }) => redacted !== endpoint)
      .map(({ _id, endpoint, redacted }) => ({
        updateOne: {
          // Matching the original value skips a document rewritten since it was read.
          filter: { _id, endpoint },
          update: { $set: { endpoint: redacted } },
        },
      }));

    if (operations.length > 0) {
      const result = await collection.bulkWrite(operations, { ordered: false });
      totalModified += result.modifiedCount;
    }

    lastId = batch[batch.length - 1]._id;
  }

  logger.info('Migration has successfully applied', { totalModified });
}

export async function down() {
  logger.info(
    'Rollback migration: nothing to do, the original access_token values cannot be restored',
  );
}
