import mongoose from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';

import { VaultReconcileRun } from './vault-reconcile-run';

const COLLECTION = 'vault_reconcile_runs';

// vault-manager is the only writer of this collection, so the tests seed it
// through the raw driver, bypassing the read-only model.
const seed = async (doc: Record<string, unknown>): Promise<void> => {
  await mongoose.connection.collection(COLLECTION).insertOne(doc);
};

const baseRun = {
  scope: { kind: 'all' },
  isRebuild: false,
  maxPages: null,
  afterId: null,
  wiped: false,
  placedPageCount: 0,
  completedAt: null,
  failure: null,
};

describe('VaultReconcileRun (read-only model of vault_reconcile_runs)', () => {
  beforeEach(async () => {
    await mongoose.connection.collection(COLLECTION).deleteMany({});
  });

  describe('findByRunId', () => {
    it('returns a running run as a view without completion fields', async () => {
      const startedAt = new Date('2026-12-01T00:00:00Z');
      await seed({
        ...baseRun,
        _id: 'run-1',
        status: 'running',
        placedPageCount: 12,
        startedAt,
      });

      const run = await VaultReconcileRun.findByRunId('run-1');

      expect(run).toEqual({
        status: 'running',
        runId: 'run-1',
        scope: { kind: 'all' },
        isRebuild: false,
        placedPageCount: 12,
        startedAt,
      });
    });

    it('returns a done run with its completedAt', async () => {
      const startedAt = new Date('2026-12-01T00:00:00Z');
      const completedAt = new Date('2026-12-01T00:05:00Z');
      await seed({
        ...baseRun,
        _id: 'run-2',
        status: 'done',
        scope: { kind: 'subtree', pagePath: '/a' },
        placedPageCount: 3,
        startedAt,
        completedAt,
      });

      const run = await VaultReconcileRun.findByRunId('run-2');

      expect(run).toMatchObject({
        status: 'done',
        runId: 'run-2',
        scope: { kind: 'subtree', pagePath: '/a' },
        completedAt,
      });
    });

    it.each([
      [{ kind: 'limit-exceeded' }],
      [{ kind: 'rebuild-required' }],
      [{ kind: 'error', message: 'boom' }],
    ])('returns a failed run with its failure %j', async (failure) => {
      const completedAt = new Date('2026-12-01T00:05:00Z');
      await seed({
        ...baseRun,
        _id: 'run-3',
        status: 'failed',
        startedAt: new Date('2026-12-01T00:00:00Z'),
        completedAt,
        failure,
      });

      const run = await VaultReconcileRun.findByRunId('run-3');

      expect(run).toMatchObject({ status: 'failed', completedAt, failure });
    });

    it('returns null for an unknown runId', async () => {
      expect(await VaultReconcileRun.findByRunId('missing')).toBeNull();
    });

    it('does not expose the vault-manager resume fields', async () => {
      await seed({
        ...baseRun,
        _id: 'run-4',
        status: 'running',
        afterId: 'abc',
        wiped: true,
        maxPages: 10,
        startedAt: new Date(),
      });

      const run = await VaultReconcileRun.findByRunId('run-4');

      expect(run).not.toHaveProperty('afterId');
      expect(run).not.toHaveProperty('wiped');
      expect(run).not.toHaveProperty('maxPages');
    });
  });

  describe('findByRunIds', () => {
    it('returns the runs of the given ids and skips the others', async () => {
      const startedAt = new Date('2026-12-01T00:00:00Z');
      await seed({ ...baseRun, _id: 'a', status: 'running', startedAt });
      await seed({ ...baseRun, _id: 'b', status: 'running', startedAt });
      await seed({ ...baseRun, _id: 'c', status: 'running', startedAt });

      const runs = await VaultReconcileRun.findByRunIds(['a', 'c', 'zzz']);

      expect(runs.map((r) => r.runId).sort()).toEqual(['a', 'c']);
    });

    it('returns an empty array for no ids', async () => {
      expect(await VaultReconcileRun.findByRunIds([])).toEqual([]);
    });
  });

  describe('findLatestFullRun', () => {
    it('returns the newest non-rebuild run of scope all', async () => {
      const completedAt = new Date('2026-12-05T00:00:00Z');
      await seed({
        ...baseRun,
        _id: 'old',
        status: 'done',
        startedAt: new Date('2026-12-01T00:00:00Z'),
        completedAt,
      });
      await seed({
        ...baseRun,
        _id: 'new',
        status: 'done',
        startedAt: new Date('2026-12-04T00:00:00Z'),
        completedAt,
      });
      // newer, but not a full reconcile
      await seed({
        ...baseRun,
        _id: 'rebuild',
        status: 'done',
        isRebuild: true,
        startedAt: new Date('2026-12-06T00:00:00Z'),
        completedAt,
      });
      await seed({
        ...baseRun,
        _id: 'subtree',
        status: 'done',
        scope: { kind: 'subtree', pagePath: '/a' },
        startedAt: new Date('2026-12-07T00:00:00Z'),
        completedAt,
      });

      const run = await VaultReconcileRun.findLatestFullRun();

      expect(run?.runId).toBe('new');
    });

    it('returns null when there is no full run', async () => {
      expect(await VaultReconcileRun.findLatestFullRun()).toBeNull();
    });
  });

  describe('ownership', () => {
    it('does not let the model create the collection or its indexes', () => {
      expect(VaultReconcileRun.schema.get('autoCreate')).toBe(false);
      expect(VaultReconcileRun.schema.get('autoIndex')).toBe(false);
      expect(VaultReconcileRun.schema.indexes()).toEqual([]);
    });
  });
});
