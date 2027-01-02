import loggerFactory from '~/utils/logger';

const logger = loggerFactory('growi:migrate:add-change-proposal-ai-indexes');

// schema.prisma declares the same indexes by name but cannot express the partial
// filter or the TTL.
const INDEXES = [
  {
    collection: 'changeproposalairecords',
    key: { proposalId: 1 },
    // Partial, not sparse: a sparse index would still take documents whose
    // proposalId is null, and two of them would collide.
    options: {
      name: 'proposalId_1',
      unique: true,
      partialFilterExpression: { proposalId: { $type: 'objectId' } },
    },
  },
  {
    collection: 'changeproposalairecords',
    key: { runId: 1 },
    options: { name: 'runId_1' },
  },
  {
    collection: 'changeproposalairecords',
    key: { threadId: 1 },
    options: { name: 'threadId_1' },
  },
  {
    collection: 'changeproposalairecords',
    key: { expiresAt: 1 },
    options: { name: 'expiresAt_1', expireAfterSeconds: 0 },
  },
  {
    collection: 'aichatreadledgers',
    key: { threadId: 1 },
    options: { name: 'threadId_1', unique: true },
  },
];

export async function up(db) {
  logger.info('Apply migration');

  // createIndex creates the collection if absent and is a no-op when the same index
  // already exists. Sequential, so one collection never builds several indexes at once.
  for (const { collection, key, options } of INDEXES) {
    await db.collection(collection).createIndex(key, options);
  }
}

export async function down(db) {
  logger.info('Rollback migration');

  for (const { collection, options } of INDEXES) {
    // indexExists() throws when the collection does not exist
    const items = await db
      .listCollections({ name: collection }, { nameOnly: true })
      .toArray();
    if (items.length === 0) {
      continue;
    }

    const target = db.collection(collection);
    if (await target.indexExists(options.name)) {
      await target.dropIndex(options.name);
    }
  }
}
