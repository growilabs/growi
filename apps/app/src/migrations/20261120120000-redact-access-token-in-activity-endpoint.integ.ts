import type { Collection, Db, Document } from 'mongodb';
import { ObjectId } from 'mongodb';
import mongoose from 'mongoose';

import { redactAccessTokenFromEndpoint } from '~/server/util/redact-access-token-from-endpoint';

const BATCH_CROSSING_COUNT = 1005;

type PlanStage = { stage?: string; indexName?: string };

// Flattens a winningPlan into its stages. Covers the classic shape
// (stage/inputStage/inputStages) and the SBE shape, where the classic-style
// tree sits under `queryPlan`.
const collectStages = (node: Document | undefined): PlanStage[] => {
  if (node == null) return [];
  if (node.queryPlan != null) return collectStages(node.queryPlan);

  const children: Document[] = [
    ...(node.inputStage != null ? [node.inputStage] : []),
    ...((node.inputStages as Document[] | undefined) ?? []),
  ];
  return [
    { stage: node.stage, indexName: node.indexName },
    ...children.flatMap(collectStages),
  ];
};

describe('redact-access-token-in-activity-endpoint', () => {
  let db: Db;
  let activities: Collection;
  let migrate: typeof import('./20261120120000-redact-access-token-in-activity-endpoint');

  const runMarker = new ObjectId().toHexString();
  const createdIds: ObjectId[] = [];

  const seed = async (endpoint: string): Promise<Document> => {
    const doc = {
      _id: new ObjectId(),
      endpoint,
      user: new ObjectId(),
      action: 'PAGE_VIEW',
      ip: '127.0.0.1',
      snapshot: { username: `user-${runMarker}` },
      createdAt: new Date('2026-11-01T00:00:00Z'),
      __v: 0,
    };
    await activities.insertOne(doc);
    createdIds.push(doc._id);
    return doc;
  };

  const findById = (id: ObjectId) => activities.findOne({ _id: id });

  beforeAll(async () => {
    migrate = await import('./20261120120000-redact-access-token-in-activity-endpoint');
    db = mongoose.connection.db as unknown as Db;
    activities = db.collection('activities');

    // Reproduce production's competing index
    // (20261111120000-add-endpoint-index-to-activities) so the plan is checked
    // against the same index set.
    await activities.createIndex({ endpoint: 1 }, { name: 'endpoint_1' });
  });

  afterAll(async () => {
    await activities.deleteMany({ _id: { $in: createdIds } });
  });

  describe('up', () => {
    const token = `tok-${runMarker}`;
    const path = `/_api/v3/pages-${runMarker}`;

    let tokenRows: Document[];
    let untouchedRows: Document[];

    beforeAll(async () => {
      tokenRows = [
        await seed(`${path}?access_token=${token}`),
        await seed(`${path}?a=1&access_token=${token}&b=%E3%81%82`),
        await seed(`${path}?access%5Ftoken=${token}`),
      ];
      untouchedRows = [
        await seed(path),
        await seed(`${path}?limit=10&offset=0`),
        await seed(`${path}?access_token=[REDACTED]`),
      ];

      await migrate.up(db);
    });

    it('redacts the access_token value of every row that carries one, as the redaction rule does', async () => {
      for (const seeded of tokenRows) {
        const stored = await findById(seeded._id);

        expect(stored?.endpoint).toBe(
          redactAccessTokenFromEndpoint(seeded.endpoint),
        );
        expect(stored?.endpoint).not.toContain(token);
        expect(stored?.endpoint).toContain('[REDACTED]');
      }
    });

    it('changes nothing but the endpoint of the redacted rows, __v included', async () => {
      for (const seeded of tokenRows) {
        const stored = await findById(seeded._id);

        expect(stored).toEqual({ ...seeded, endpoint: stored?.endpoint });
      }
    });

    it('leaves rows without an access_token value untouched', async () => {
      for (const seeded of untouchedRows) {
        expect(await findById(seeded._id)).toEqual(seeded);
      }
    });

    it('leaves every row identical when run a second time', async () => {
      const ids = [...tokenRows, ...untouchedRows].map((d) => d._id);
      const afterFirstRun = await activities
        .find({ _id: { $in: ids } })
        .sort({ _id: 1 })
        .toArray();

      await migrate.up(db);

      const afterSecondRun = await activities
        .find({ _id: { $in: ids } })
        .sort({ _id: 1 })
        .toArray();
      expect(afterSecondRun).toEqual(afterFirstRun);
    });
  });

  it('redacts every token row even when they span more than one batch', async () => {
    const token = `bulk-${runMarker}`;
    const docs = Array.from({ length: BATCH_CROSSING_COUNT }, () => ({
      _id: new ObjectId(),
      endpoint: `/_api/v3/batch-${runMarker}?access_token=${token}`,
      __v: 0,
    }));
    await activities.insertMany(docs);
    createdIds.push(...docs.map((d) => d._id));

    await migrate.up(db);

    const ids = docs.map((d) => d._id);
    const expected = redactAccessTokenFromEndpoint(docs[0].endpoint);
    expect(
      await activities.countDocuments({ _id: { $in: ids }, endpoint: expected }),
    ).toBe(BATCH_CROSSING_COUNT);
    expect(
      await activities.countDocuments({
        _id: { $in: ids },
        endpoint: { $regex: token },
      }),
    ).toBe(0);
  });

  describe('findRedactionBatch query plan', () => {
    beforeAll(async () => {
      await seed(`/_api/v3/plan-${runMarker}?access_token=plan`);
    });

    it.each([
      ['the first batch', null],
      ['a following batch', new ObjectId('000000000000000000000000')],
    ])('scans the _id index without a SORT stage for %s', async (_label, lastId) => {
      const explained = await migrate
        .findRedactionBatch(activities, lastId)
        .explain();

      const stages = collectStages(explained.queryPlanner?.winningPlan);

      expect(stages).toContainEqual(
        expect.objectContaining({ stage: 'IXSCAN', indexName: '_id_' }),
      );
      expect(stages.map((s) => s.stage)).not.toContain('SORT');
    });
  });
});
