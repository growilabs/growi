import mongoose from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';

import { VaultInstruction } from './vault-instruction';

const insert = async (
  op: 'reconcile' | 'rebuild',
  runId: string,
  state: { processedAt?: Date; abandonedAt?: Date } = {},
): Promise<void> => {
  await VaultInstruction.create({
    op,
    payload:
      op === 'rebuild'
        ? { runId }
        : { runId, scope: { kind: 'all' }, maxPages: null },
    issuedAt: new Date(),
    ...state,
  });
};

describe('VaultInstruction.findPendingRunIds', () => {
  beforeEach(async () => {
    await mongoose.connection.collection('vault_instructions').deleteMany({});
  });

  it('returns the run ids of the instructions of the op that are neither processed nor abandoned', async () => {
    await insert('reconcile', 'pending');
    await insert('reconcile', 'processed', { processedAt: new Date() });
    await insert('reconcile', 'abandoned', { abandonedAt: new Date() });
    await insert('rebuild', 'pending-rebuild');

    expect(await VaultInstruction.findPendingRunIds('reconcile')).toEqual([
      'pending',
    ]);
    expect(await VaultInstruction.findPendingRunIds('rebuild')).toEqual([
      'pending-rebuild',
    ]);
  });

  it('limits the result to the given run ids', async () => {
    await insert('reconcile', 'a');
    await insert('reconcile', 'b');

    expect(
      await VaultInstruction.findPendingRunIds('reconcile', ['b', 'c']),
    ).toEqual(['b']);
    expect(await VaultInstruction.findPendingRunIds('reconcile', [])).toEqual(
      [],
    );
  });

  it('limits the result to the given scope kind', async () => {
    await insert('reconcile', 'full');
    await VaultInstruction.create({
      op: 'reconcile',
      payload: {
        runId: 'subtree',
        scope: { kind: 'subtree', pagePath: '/a' },
        maxPages: 10,
      },
      issuedAt: new Date(),
    });

    expect(
      await VaultInstruction.findPendingRunIds('reconcile', undefined, {
        scopeKind: 'all',
      }),
    ).toEqual(['full']);
  });
});
