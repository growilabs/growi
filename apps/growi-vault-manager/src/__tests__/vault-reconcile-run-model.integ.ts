/**
 * Integration tests for VaultReconcileRunModel (the reconcile run records)
 * against a real MongoDB. The worker's server does not touch this collection,
 * so the tests use its live connection.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { VaultReconcileRunModel } from '../models/vault-reconcile-run.js';

const THIRTY_DAYS_SECONDS = 60 * 60 * 24 * 30;

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'VaultReconcileRunModel (integration)',
  () => {
    beforeAll(async () => {
      await VaultReconcileRunModel.init();
    });

    beforeEach(async () => {
      await VaultReconcileRunModel.deleteMany({});
    });

    it('starts a running run at the beginning', async () => {
      const runId = randomUUID();
      const before = Date.now();

      const run = await VaultReconcileRunModel.startOrLoad(
        runId,
        { kind: 'subtree', pagePath: '/team' },
        false,
        1000,
      );

      expect(run).toEqual({
        runId,
        scope: { kind: 'subtree', pagePath: '/team' },
        isRebuild: false,
        maxPages: 1000,
        status: 'running',
        afterId: null,
        wiped: false,
        placedPageCount: 0,
        startedAt: expect.any(Date),
      });
      expect(run.startedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    });

    it('loads the existing run for the same runId without resetting its progress', async () => {
      const runId = randomUUID();
      const started = await VaultReconcileRunModel.startOrLoad(
        runId,
        { kind: 'all' },
        true,
        null,
      );
      await VaultReconcileRunModel.markWiped(runId);
      await VaultReconcileRunModel.advance(runId, 'page-0010', 10);
      await VaultReconcileRunModel.advance(runId, 'page-0015', 5);

      const loaded = await VaultReconcileRunModel.startOrLoad(
        runId,
        { kind: 'page', pagePath: '/other' },
        false,
        1,
      );

      expect(loaded).toEqual({
        runId,
        scope: { kind: 'all' },
        isRebuild: true,
        maxPages: null,
        status: 'running',
        afterId: 'page-0015',
        wiped: true,
        placedPageCount: 15,
        startedAt: started.startedAt,
      });
      expect(await VaultReconcileRunModel.countDocuments({})).toBe(1);
    });

    it('finishes a run as done', async () => {
      const runId = randomUUID();
      await VaultReconcileRunModel.startOrLoad(
        runId,
        { kind: 'all' },
        false,
        null,
      );
      const completedAt = new Date();

      await VaultReconcileRunModel.finish(runId, {
        status: 'done',
        completedAt,
      });

      const run = await VaultReconcileRunModel.startOrLoad(
        runId,
        { kind: 'all' },
        false,
        null,
      );
      expect(run).toMatchObject({ status: 'done', completedAt });
      expect(run).not.toHaveProperty('failure');
    });

    it.each([
      { kind: 'limit-exceeded' as const },
      { kind: 'rebuild-required' as const },
      { kind: 'error' as const, message: 'disk full' },
    ])('finishes a run as failed with $kind', async (failure) => {
      const runId = randomUUID();
      await VaultReconcileRunModel.startOrLoad(
        runId,
        { kind: 'page', pagePath: '/a' },
        false,
        10,
      );
      const completedAt = new Date();

      await VaultReconcileRunModel.finish(runId, {
        status: 'failed',
        completedAt,
        failure,
      });

      const run = await VaultReconcileRunModel.startOrLoad(
        runId,
        { kind: 'page', pagePath: '/a' },
        false,
        10,
      );
      expect(run).toMatchObject({ status: 'failed', completedAt, failure });
    });

    it('keeps the first outcome and progress once a run has finished', async () => {
      const runId = randomUUID();
      await VaultReconcileRunModel.startOrLoad(
        runId,
        { kind: 'all' },
        false,
        null,
      );
      await VaultReconcileRunModel.advance(runId, 'page-1', 1);
      const completedAt = new Date();
      await VaultReconcileRunModel.finish(runId, {
        status: 'done',
        completedAt,
      });

      await VaultReconcileRunModel.advance(runId, 'page-2', 1);
      await VaultReconcileRunModel.finish(runId, {
        status: 'failed',
        completedAt: new Date(completedAt.getTime() + 1000),
        failure: { kind: 'error', message: 'late' },
      });

      const run = await VaultReconcileRunModel.startOrLoad(
        runId,
        { kind: 'all' },
        false,
        null,
      );
      expect(run).toMatchObject({
        status: 'done',
        completedAt,
        afterId: 'page-1',
        placedPageCount: 1,
      });
    });

    it('expires finished runs 30 days after completion, and indexes the latest-run lookup', async () => {
      const indexes = await VaultReconcileRunModel.collection.indexes();

      expect(
        indexes.find((index) => index.key.completedAt === 1),
      ).toMatchObject({ expireAfterSeconds: THIRTY_DAYS_SECONDS });
      expect(indexes.map((index) => index.key)).toContainEqual({
        isRebuild: 1,
        'scope.kind': 1,
        startedAt: -1,
      });
    });
  },
);
