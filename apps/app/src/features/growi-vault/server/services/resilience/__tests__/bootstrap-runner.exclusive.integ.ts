import type {
  VaultInstruction as Instruction,
  VaultReconcileRunFailure,
} from '@growi/core/dist/interfaces/vault';
import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VaultInstruction } from '~/features/growi-vault/server/models/vault-instruction';
import { VaultReconcileRun } from '~/features/growi-vault/server/models/vault-reconcile-run';
import { VaultSyncState } from '~/features/growi-vault/server/models/vault-sync-state';
import { writeInstruction } from '~/features/growi-vault/server/services/vault-instruction-writer';

import {
  type BootstrapRunner,
  type BootstrapRunnerDeps,
  createBootstrapRunner,
} from '../bootstrap-runner';

const runs = () => mongoose.connection.collection('vault_reconcile_runs');

const createRunner = (
  overrides: Partial<BootstrapRunnerDeps> = {},
): BootstrapRunner =>
  createBootstrapRunner({
    vaultSyncState: VaultSyncState,
    writeInstruction,
    vaultReconcileRun: VaultReconcileRun,
    isRebuildPending: async (runId) =>
      (await VaultInstruction.findPendingRunIds('rebuild', [runId])).length > 0,
    retryConfig: { maxAttempts: 3, baseBackoffMs: 0, maxBackoffMs: 0 },
    heartbeatIntervalMs: 60_000,
    heartbeatStaleMs: 120_000,
    getBootstrapOnStartEnv: () => 'true',
    runPollIntervalMs: 10,
    ...overrides,
  });

const syncState = async () =>
  VaultSyncState.findOne({ _id: 'singleton' }).lean().exec();

/** The runId the bootstrap waits on, once it has moved to waiting. */
const waitingRunId = async (): Promise<string> =>
  vi.waitFor(async () => {
    const state = await syncState();
    expect(state?.bootstrapState).toBe('verifying');
    const runId = state?.bootstrapRunId;
    if (runId == null) {
      throw new Error('no run id yet');
    }
    return runId;
  });

/** Stands in for vault-manager recording how a run went. */
const recordRun = async (
  runId: string,
  outcome:
    | { readonly status: 'running'; readonly placedPageCount?: number }
    | { readonly status: 'done'; readonly placedPageCount?: number }
    | {
        readonly status: 'failed';
        readonly failure: VaultReconcileRunFailure;
      },
): Promise<void> => {
  const ended = outcome.status !== 'running';
  await runs().updateOne(
    { _id: runId as unknown as never },
    {
      $set: {
        scope: { kind: 'all' },
        isRebuild: true,
        status: outcome.status,
        placedPageCount:
          'placedPageCount' in outcome ? (outcome.placedPageCount ?? 0) : 0,
        startedAt: new Date(),
        completedAt: ended ? new Date() : null,
        failure: outcome.status === 'failed' ? outcome.failure : null,
      },
    },
    { upsert: true },
  );
};

const rebuildInstructions = async () =>
  VaultInstruction.find({ op: 'rebuild' }).lean().exec();

let runner: BootstrapRunner | undefined;

afterEach(async () => {
  await runner?.stop();
  runner = undefined;
  await mongoose.connection.collection('vault_sync_state').deleteMany({});
  await mongoose.connection.collection('vault_instructions').deleteMany({});
  await runs().deleteMany({});
});

describe('BootstrapRunner waiting on a rebuild run', () => {
  it('writes a rebuild instruction with the run id it waits on, and ends done when the run is done', async () => {
    runner = createRunner();
    const bootstrapped = runner.bootstrap({ triggerSource: 'env-true' });

    const runId = await waitingRunId();
    const instructions = await rebuildInstructions();
    expect(instructions.map((i) => i.payload.runId)).toEqual([runId]);

    await recordRun(runId, { status: 'done', placedPageCount: 3 });
    await bootstrapped;

    const state = await syncState();
    expect(state?.bootstrapState).toBe('done');
    expect(state?.bootstrapProcessed).toBe(3);
    expect(state?.bootstrapLastError ?? null).toBeNull();
  });

  it('keeps waiting while the run is running, and ends failed when the run fails', async () => {
    runner = createRunner();
    const bootstrapped = runner.bootstrap({ triggerSource: 'env-true' });

    const runId = await waitingRunId();
    await recordRun(runId, { status: 'running', placedPageCount: 1 });
    await vi.waitFor(async () => {
      expect((await syncState())?.bootstrapProcessed).toBe(1);
    });
    expect((await syncState())?.bootstrapState).toBe('verifying');

    await recordRun(runId, {
      status: 'failed',
      failure: { kind: 'error', message: 'disk full' },
    });
    await bootstrapped;

    const state = await syncState();
    expect(state?.bootstrapState).toBe('failed');
    expect(state?.bootstrapLastError).toContain('disk full');
  });

  it('ends failed when vault-manager abandons the rebuild instruction without recording a run', async () => {
    runner = createRunner();
    const bootstrapped = runner.bootstrap({ triggerSource: 'env-true' });
    const runId = await waitingRunId();

    // What a vault-manager that does not know the op does.
    await mongoose.connection
      .collection('vault_instructions')
      .updateOne(
        { op: 'rebuild', 'payload.runId': runId },
        { $set: { abandonedAt: new Date() } },
      );
    await bootstrapped;

    const state = await syncState();
    expect(state?.bootstrapState).toBe('failed');
    expect(state?.bootstrapLastError).toContain('without recording its run');
  });

  it('ends failed, after signalling running, when the rebuild instruction cannot be written', async () => {
    const onRunning = vi.fn();
    runner = createRunner({
      writeInstruction: async (_instruction: Instruction) => false,
    });

    await runner.bootstrap({ triggerSource: 'admin-force-wipe', onRunning });

    expect(onRunning).toHaveBeenCalledOnce();
    const state = await syncState();
    expect(state?.bootstrapState).toBe('failed');
    expect(state?.bootstrapLastError).toEqual(expect.any(String));
    expect(await rebuildInstructions()).toEqual([]);
  });

  it('resumes only waiting after a restart in the waiting state, writing no instruction', async () => {
    await VaultSyncState.updateOne(
      { _id: 'singleton' },
      {
        $set: {
          bootstrapState: 'verifying',
          bootstrapRunId: 'run-before-restart',
          // The process that started the run is gone.
          bootstrapHeartbeatAt: new Date(0),
        },
      },
      { upsert: true },
    );
    await recordRun('run-before-restart', { status: 'running' });

    runner = createRunner();
    const resumed = runner.initOnStartup();
    await vi.waitFor(async () => {
      const heartbeatAt = (await syncState())?.bootstrapHeartbeatAt;
      expect(heartbeatAt?.getTime()).toBeGreaterThan(0);
    });
    expect((await syncState())?.bootstrapState).toBe('verifying');

    await recordRun('run-before-restart', { status: 'done' });
    await resumed;

    const state = await syncState();
    expect(state?.bootstrapState).toBe('done');
    expect(state?.bootstrapRunId).toBe('run-before-restart');
    expect(await rebuildInstructions()).toEqual([]);
  });

  it('does not end a newer run when the run it waited on was superseded', async () => {
    runner = createRunner();
    const bootstrapped = runner.bootstrap({ triggerSource: 'env-true' });
    const olderRunId = await waitingRunId();

    // Another instance started a newer rebuild meanwhile.
    await VaultSyncState.updateOne(
      { _id: 'singleton' },
      { $set: { bootstrapRunId: 'newer-run' } },
    );
    await recordRun(olderRunId, {
      status: 'failed',
      failure: { kind: 'error', message: 'superseded by a rebuild' },
    });
    await bootstrapped;

    const state = await syncState();
    expect(state?.bootstrapState).toBe('verifying');
    expect(state?.bootstrapRunId).toBe('newer-run');
  });
});
