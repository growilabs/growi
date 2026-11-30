/**
 * Integration tests for the abandoned-state behaviour of VaultInstructionModel
 * against a real MongoDB.
 *
 * This worker's in-process server is stopped while each test runs, otherwise
 * its change stream would pick up and apply the seeded instructions.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';

import { VaultInstructionModel } from '../models/vault-instruction.js';
import { restartIntegServer } from './setup/integ-server.js';

const THIRTY_DAYS_SECONDS = 60 * 60 * 24 * 30;

type LegacyDoc = {
  _id?: mongoose.Types.ObjectId;
  op?: string;
  issuedAt?: Date;
  processedAt?: Date | null;
  abandonedAt?: Date | null;
  attempts?: number;
  lastError?: string | null;
};

// Inserted through the native collection so Mongoose defaults never add
// `abandonedAt` to a document that is meant to look like an older version's.
async function insertRaw(doc: LegacyDoc): Promise<mongoose.Types.ObjectId> {
  const _id = doc._id ?? new mongoose.Types.ObjectId();
  await VaultInstructionModel.collection.insertOne({
    op: 'upsert',
    payload: { namespace: 'public', pageId: randomUUID() },
    issuedAt: new Date(),
    processedAt: null,
    attempts: 0,
    lastError: null,
    ...doc,
    _id,
  });
  return _id;
}

function findRaw(
  id: mongoose.Types.ObjectId,
): Promise<Record<string, unknown> | null> {
  return VaultInstructionModel.collection.findOne({ _id: id });
}

async function drainedIds(): Promise<string[]> {
  const docs =
    await VaultInstructionModel.drainCursor().lean<
      { _id: mongoose.Types.ObjectId }[]
    >();
  return docs.map((d) => String(d._id));
}

async function withServerStopped(scenario: () => Promise<void>): Promise<void> {
  let failure: unknown;
  await restartIntegServer(async () => {
    await mongoose.connect(process.env.MONGO_URI as string);
    try {
      await VaultInstructionModel.init();
      await VaultInstructionModel.deleteMany({});
      await scenario();
    } catch (error) {
      failure = error;
    } finally {
      await VaultInstructionModel.deleteMany({});
      await mongoose.disconnect();
    }
  });
  if (failure != null) {
    throw failure;
  }
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'VaultInstructionModel abandoned state',
  () => {
    it('leaves abandoned and processed instructions out of the drain', async () => {
      await withServerStopped(async () => {
        const pending = await insertRaw({ abandonedAt: null });
        await insertRaw({ abandonedAt: new Date() });
        await insertRaw({ processedAt: new Date() });

        expect(await drainedIds()).toEqual([String(pending)]);
      });
    });

    it('treats a document without the abandonedAt field as unprocessed', async () => {
      await withServerStopped(async () => {
        const legacy = await insertRaw({});
        const raw = await findRaw(legacy);
        expect(raw).not.toHaveProperty('abandonedAt');

        expect(await drainedIds()).toEqual([String(legacy)]);
      });
    });

    it('orders instructions with the same issuedAt by _id', async () => {
      await withServerStopped(async () => {
        const issuedAt = new Date();
        await VaultInstructionModel.collection.insertMany(
          ['3', '1', '2'].map((n) => ({
            _id: new mongoose.Types.ObjectId(`00000000000000000000000${n}`),
            op: 'upsert',
            payload: { namespace: 'public' },
            issuedAt,
            processedAt: null,
            attempts: 0,
            lastError: null,
          })),
          { ordered: true },
        );

        expect(await drainedIds()).toEqual([
          '000000000000000000000001',
          '000000000000000000000002',
          '000000000000000000000003',
        ]);
      });
    });

    it('abandons only unprocessed instructions that were attempted', async () => {
      await withServerStopped(async () => {
        const attempted = await insertRaw({ attempts: 3, lastError: 'boom' });
        const fresh = await insertRaw({ attempts: 0 });
        const processed = await insertRaw({
          attempts: 2,
          processedAt: new Date(),
        });
        // Recent, so the 30-day TTL monitor cannot delete it mid-test.
        const alreadyAbandonedAt = new Date(Date.now() - 60_000);
        const alreadyAbandoned = await insertRaw({
          attempts: 5,
          abandonedAt: alreadyAbandonedAt,
        });

        const count = await VaultInstructionModel.abandonLegacyFailures();

        expect(count).toBe(1);
        expect((await findRaw(attempted))?.abandonedAt).toBeInstanceOf(Date);
        expect(await drainedIds()).toEqual([String(fresh)]);
        expect((await findRaw(fresh))?.abandonedAt ?? null).toBeNull();
        expect((await findRaw(processed))?.abandonedAt ?? null).toBeNull();
        expect((await findRaw(alreadyAbandoned))?.abandonedAt).toEqual(
          alreadyAbandonedAt,
        );
        expect(await VaultInstructionModel.countAbandoned()).toBe(2);
      });
    });

    it('records abandonedAt, attempts and lastError in markAbandoned', async () => {
      await withServerStopped(async () => {
        const id = await insertRaw({});
        const doc = await VaultInstructionModel.findById(id);

        await doc?.markAbandoned(6, 'gave up');

        const raw = await findRaw(id);
        expect(raw?.abandonedAt).toBeInstanceOf(Date);
        expect(raw?.attempts).toBe(6);
        expect(raw?.lastError).toBe('gave up');
        expect(raw?.processedAt).toBeNull();
        expect(await drainedIds()).toEqual([]);
      });
    });

    it('leaves abandoned instructions untouched when superseding earlier ones', async () => {
      await withServerStopped(async () => {
        // Recent, so the 30-day TTL monitor cannot delete it mid-test.
        const abandonedAt = new Date(Date.now() - 60_000);
        const abandoned = await insertRaw({
          issuedAt: new Date('2026-01-01T00:00:00Z'),
          abandonedAt,
        });
        const pending = await insertRaw({
          issuedAt: new Date('2026-01-01T00:00:00Z'),
        });

        await VaultInstructionModel.supersedeUnprocessedBefore(
          new Date('2026-02-01T00:00:00Z'),
        );

        const abandonedRaw = await findRaw(abandoned);
        expect(abandonedRaw?.abandonedAt).toEqual(abandonedAt);
        expect(abandonedRaw?.processedAt).toBeNull();
        expect((await findRaw(pending))?.processedAt).toBeInstanceOf(Date);
      });
    });

    // Asserts the schema declaration: per-worker databases keep indexes from
    // earlier runs, so the live collection would pass without it.
    it('declares a TTL index that expires abandoned instructions after 30 days', () => {
      expect(VaultInstructionModel.schema.indexes()).toContainEqual([
        { abandonedAt: 1 },
        expect.objectContaining({ expireAfterSeconds: THIRTY_DAYS_SECONDS }),
      ]);
    });
  },
);
