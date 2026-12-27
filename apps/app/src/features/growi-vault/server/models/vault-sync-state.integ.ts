import mongoose from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';

import { VaultSyncState } from './vault-sync-state';

const COLLECTION = 'vault_sync_state';

// The singleton's _id is a string, which the driver's default ObjectId typing rejects.
const rawCollection = () =>
  mongoose.connection.collection<{ _id: string; [field: string]: unknown }>(
    COLLECTION,
  );

describe('VaultSyncState placement fields', () => {
  beforeEach(async () => {
    await rawCollection().deleteMany({});
  });

  it('stores bootstrapRunId, the field apps/app owns', async () => {
    await VaultSyncState.create({ _id: 'singleton' });

    await VaultSyncState.updateOne(
      { _id: 'singleton' },
      { $set: { bootstrapRunId: 'run-1' } },
    );

    const doc = await VaultSyncState.findById('singleton').lean();
    expect(doc?.bootstrapRunId).toBe('run-1');
  });

  it('defaults bootstrapRunId to null', async () => {
    await VaultSyncState.create({ _id: 'singleton' });

    const doc = await VaultSyncState.findById('singleton').lean();
    expect(doc?.bootstrapRunId).toBeNull();
  });

  it('reads contentFormatVersion and applyRetry written by vault-manager', async () => {
    const since = new Date('2026-12-01T00:00:00Z');
    await rawCollection().insertOne({
      _id: 'singleton',
      contentFormatVersion: 2,
      applyRetry: {
        op: 'place-pages',
        attempts: 3,
        since,
        lastError: 'boom',
      },
    });

    const doc = await VaultSyncState.findById('singleton').lean();

    expect(doc?.contentFormatVersion).toBe(2);
    expect(doc?.applyRetry).toEqual({
      op: 'place-pages',
      attempts: 3,
      since,
      lastError: 'boom',
    });
  });

  it('leaves a vault-manager-owned field alone when apps/app updates its own field', async () => {
    const applyRetry = {
      op: 'reconcile',
      attempts: 1,
      since: new Date('2026-12-01T00:00:00Z'),
      lastError: 'x',
    };
    await rawCollection().insertOne({
      _id: 'singleton',
      contentFormatVersion: 2,
      applyRetry,
    });

    await VaultSyncState.updateOne(
      { _id: 'singleton' },
      { $set: { bootstrapRunId: 'run-9' } },
    );

    const raw = await rawCollection().findOne({ _id: 'singleton' });
    expect(raw?.contentFormatVersion).toBe(2);
    expect(raw?.applyRetry).toEqual(applyRetry);
  });

  it('does not write contentFormatVersion or applyRetry when apps/app creates the document', async () => {
    await VaultSyncState.create({ _id: 'singleton' });

    const raw = await rawCollection().findOne({ _id: 'singleton' });
    expect(raw).not.toHaveProperty('contentFormatVersion');
    expect(raw).not.toHaveProperty('applyRetry');
  });

  it('still reads a document that keeps the removed page-reading bootstrap fields', async () => {
    await rawCollection().insertOne({
      _id: 'singleton',
      bootstrapState: 'done',
      bootstrapProcessed: 5,
      bootstrapCursor: new mongoose.Types.ObjectId(),
      bootstrapStreamSnapshotMaxId: new mongoose.Types.ObjectId(),
      bootstrapCompletenessLastCheckedAt: new Date(),
      bootstrapCompletenessLastResult: 'ok',
    });

    const doc = await VaultSyncState.findById('singleton').lean();
    expect(doc?.bootstrapState).toBe('done');
    expect(doc?.bootstrapProcessed).toBe(5);

    await VaultSyncState.updateOne(
      { _id: 'singleton' },
      { $set: { bootstrapState: 'running', bootstrapRunId: null } },
    );
    expect(
      (await VaultSyncState.findById('singleton').lean())?.bootstrapState,
    ).toBe('running');
  });
});
