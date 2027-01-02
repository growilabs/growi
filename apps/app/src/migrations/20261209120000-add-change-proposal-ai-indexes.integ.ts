import mongoose from 'mongoose';

const indexesByName = async (collectionName: string) => {
  const indexes = await mongoose.connection
    .collection(collectionName)
    .indexes();
  return new Map(indexes.map((index) => [index.name, index]));
};

describe('add-change-proposal-ai-indexes', () => {
  let migrate: typeof import('./20261209120000-add-change-proposal-ai-indexes');

  beforeAll(async () => {
    migrate = await import('./20261209120000-add-change-proposal-ai-indexes');
  });

  it('gives changeproposalairecords a partial unique proposalId index, runId and threadId indexes, and a TTL index on expiresAt only', async () => {
    await migrate.up(mongoose.connection.db);

    const byName = await indexesByName('changeproposalairecords');

    const proposalId = byName.get('proposalId_1');
    expect(proposalId?.key).toEqual({ proposalId: 1 });
    expect(proposalId?.unique).toBe(true);
    expect(proposalId?.sparse).not.toBe(true);
    expect(proposalId?.partialFilterExpression).toEqual({
      proposalId: { $type: 'objectId' },
    });

    expect(byName.get('runId_1')?.key).toEqual({ runId: 1 });
    expect(byName.get('threadId_1')?.key).toEqual({ threadId: 1 });
    expect(byName.get('threadId_1')?.unique).not.toBe(true);

    expect(byName.get('expiresAt_1')?.key).toEqual({ expiresAt: 1 });
    expect(byName.get('expiresAt_1')?.expireAfterSeconds).toBe(0);
    expect(
      [...byName.values()]
        .filter((index) => index.expireAfterSeconds != null)
        .map((index) => index.name),
    ).toEqual(['expiresAt_1']);
  });

  it('gives aichatreadledgers a unique threadId index and no TTL index', async () => {
    await migrate.up(mongoose.connection.db);

    const byName = await indexesByName('aichatreadledgers');

    expect(byName.get('threadId_1')?.key).toEqual({ threadId: 1 });
    expect(byName.get('threadId_1')?.unique).toBe(true);
    expect(
      [...byName.values()].some((index) => index.expireAfterSeconds != null),
    ).toBe(false);
  });

  it('is a no-op when run again', async () => {
    await migrate.up(mongoose.connection.db);
    const records = await indexesByName('changeproposalairecords');
    const ledgers = await indexesByName('aichatreadledgers');

    await migrate.up(mongoose.connection.db);

    expect(await indexesByName('changeproposalairecords')).toEqual(records);
    expect(await indexesByName('aichatreadledgers')).toEqual(ledgers);
  });
});
