import { EventEmitter } from 'node:events';
import type { VaultReconcileRunFailure } from '@growi/core/dist/interfaces/vault';
import mongoose from 'mongoose';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { VaultInstruction } from '~/features/growi-vault/server/models/vault-instruction';
import { VaultReconcileLog } from '~/features/growi-vault/server/models/vault-reconcile-log';
import { VaultReconcileRun } from '~/features/growi-vault/server/models/vault-reconcile-run';
import { writeInstruction } from '~/features/growi-vault/server/services/vault-instruction-writer';
import type Crowi from '~/server/crowi';
import { configManager } from '~/server/service/config-manager';
import type { S2sMessagingService } from '~/server/service/s2s-messaging/base';

import { createHistoryStore } from '../reconcile-history-store';
import {
  createVaultReconcileService,
  type ReconcileConfigManager,
  type VaultReconcileServiceDeps,
} from '../reconcile-service';
import { createReconcileTargetFinder } from '../reconcile-target';

class MockPageEvent extends EventEmitter {
  onCreate = () => {};
  onUpdate = () => {};
  onCreateMany = () => {};
  onAddSeenUsers = () => {};
}

const GRANT_PUBLIC = 1;
const GRANT_OWNER = 4;
const GRANT_USER_GROUP = 5;

type Limits = {
  maxUserPages: number;
  maxAdminPages: number;
  maxPerUser: number;
  maxSystem: number;
  adminBypass: boolean;
  rejectWhenBootstrapNotDone: boolean;
};

const DEFAULT_LIMITS: Limits = {
  maxUserPages: 100,
  maxAdminPages: 1000,
  maxPerUser: 1,
  maxSystem: 2,
  adminBypass: true,
  rejectWhenBootstrapNotDone: true,
};

function makeConfigManager(
  limits: Partial<Limits> = {},
): ReconcileConfigManager {
  const l = { ...DEFAULT_LIMITS, ...limits };
  const values = {
    'app:vaultReconcileMaxPagesPerUserRequest': l.maxUserPages,
    'app:vaultReconcileMaxPagesPerAdminRequest': l.maxAdminPages,
    'app:vaultReconcileMaxConcurrentPerUser': l.maxPerUser,
    'app:vaultReconcileMaxConcurrentSystem': l.maxSystem,
    'app:vaultReconcileAdminBypassCapacityLimit': l.adminBypass,
    'app:vaultReconcileRejectWhenBootstrapNotDone':
      l.rejectWhenBootstrapNotDone,
  };
  return {
    getConfig: <K extends keyof typeof values>(key: K) => values[key],
  };
}

// biome-ignore lint/suspicious/noExplicitAny: the Page model factory is untyped
let Page: any;

beforeAll(async () => {
  configManager.setS2sMessagingService(mock<S2sMessagingService>());
  await configManager.loadConfigs();
  const pageModule = await import('~/server/models/page');
  Page = pageModule.default(
    mock<Crowi>({ events: { page: new MockPageEvent() } }),
  );
});

beforeEach(async () => {
  // The system-wide count reads every acceptance record, so each test starts
  // empty; emptying whole collections is why this file is an exclusive one.
  await mongoose.connection.collection('vault_reconcile_log').deleteMany({});
  await mongoose.connection.collection('vault_instructions').deleteMany({});
  await mongoose.connection.collection('vault_reconcile_runs').deleteMany({});
  await mongoose.connection
    .collection('pages')
    .deleteMany({ path: { $regex: '^/reconcile-' } });
});

/** A fresh service over the shared DB; building a second one stands in for an apps/app restart. */
function buildService(
  opts: {
    limits?: Partial<Limits>;
    bootstrapState?: string;
    writeInstruction?: VaultReconcileServiceDeps['writeInstruction'];
  } = {},
) {
  return createVaultReconcileService({
    targetFinder: createReconcileTargetFinder({ pageModel: Page }),
    historyStore: createHistoryStore({
      vaultReconcileLog: VaultReconcileLog,
      vaultReconcileRun: VaultReconcileRun,
      vaultInstruction: VaultInstruction,
    }),
    writeInstruction: opts.writeInstruction ?? writeInstruction,
    resilienceLayer: {
      getStatus: async () => ({
        bootstrap: { state: opts.bootstrapState ?? 'done' },
      }),
    },
    configManager: makeConfigManager(opts.limits),
  });
}

const newUserId = () => new mongoose.Types.ObjectId().toString();

async function insertPage(
  path: string,
  fields: Record<string, unknown> = {},
): Promise<void> {
  await Page.create({
    path,
    grant: GRANT_PUBLIC,
    descendantCount: 0,
    revision: new mongoose.Types.ObjectId(),
    ...fields,
  });
}

async function acceptOrFail(
  service: ReturnType<typeof buildService>,
  path: string,
  userId: string,
  isAdmin = false,
): Promise<string> {
  const result = await service.submit({
    targetType: 'sub-tree',
    targetPath: path,
    triggeredBy: { userId, isAdmin },
  });
  if (result.status !== 'accepted') {
    throw new Error(`expected accepted, got ${JSON.stringify(result)}`);
  }
  return result.reconcileId;
}

/** Write the run record vault-manager keeps for a runId. */
async function putRun(
  runId: string,
  state:
    | { status: 'running'; placedPageCount?: number }
    | { status: 'done'; placedPageCount?: number }
    | { status: 'failed'; failure: VaultReconcileRunFailure },
): Promise<void> {
  const finished = state.status !== 'running';
  await mongoose.connection
    .collection<{ _id: string } & Record<string, unknown>>(
      'vault_reconcile_runs',
    )
    .insertOne({
      _id: runId,
      scope: { kind: 'subtree', pagePath: '/reconcile' },
      isRebuild: false,
      status: state.status,
      placedPageCount: 'placedPageCount' in state ? state.placedPageCount : 0,
      startedAt: new Date(),
      completedAt: finished ? new Date() : null,
      failure: state.status === 'failed' ? state.failure : null,
    });
}

async function finishInstruction(
  runId: string,
  how: 'processed' | 'abandoned',
): Promise<void> {
  const field = how === 'processed' ? 'processedAt' : 'abandonedAt';
  await VaultInstruction.updateOne(
    { 'payload.runId': runId },
    { $set: { [field]: new Date() } },
  );
}

describe('acceptance', () => {
  it('writes one reconcile instruction for the subtree, capped at the role limit, and an acceptance record for its runId', async () => {
    await insertPage('/reconcile-a', { descendantCount: 3 });
    const userId = newUserId();

    const reconcileId = await acceptOrFail(
      buildService({ limits: { maxAdminPages: 50 } }),
      '/reconcile-a',
      userId,
      true,
    );

    const instructions = await VaultInstruction.find({}).lean();
    expect(instructions).toHaveLength(1);
    expect(instructions[0].op).toBe('reconcile');
    expect(instructions[0].payload).toMatchObject({
      runId: reconcileId,
      scope: { kind: 'subtree', pagePath: '/reconcile-a' },
      maxPages: 50,
    });

    const records = await VaultReconcileLog.find({}).lean();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      reconcileId,
      targetType: 'sub-tree',
      targetPath: '/reconcile-a',
      descendantCount: 3,
      rejectReason: null,
      triggeredBy: { isAdmin: true },
    });
    expect(String(records[0].triggeredBy.userId)).toBe(userId);
  });

  it('limits a page reconcile to that page', async () => {
    await insertPage('/reconcile-p');

    const result = await buildService().submit({
      targetType: 'page',
      targetPath: '/reconcile-p',
      triggeredBy: { userId: newUserId(), isAdmin: false },
    });

    expect(result.status).toBe('accepted');
    const instruction = await VaultInstruction.findOne({}).lean();
    expect(instruction?.payload.scope).toEqual({
      kind: 'page',
      pagePath: '/reconcile-p',
    });
    expect(instruction?.payload.maxPages).toBe(DEFAULT_LIMITS.maxUserPages);
  });

  it('answers a general user without the descendant count, and an admin with it', async () => {
    await insertPage('/reconcile-c', { descendantCount: 7 });
    const service = buildService({ limits: { maxPerUser: 5, maxSystem: 5 } });

    const asUser = await service.submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-c',
      triggeredBy: { userId: newUserId(), isAdmin: false },
    });
    const asAdmin = await service.submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-c',
      triggeredBy: { userId: newUserId(), isAdmin: true },
    });

    expect(asUser).toEqual({
      status: 'accepted',
      reconcileId: expect.any(String),
    });
    expect(asAdmin).toEqual({
      status: 'accepted',
      reconcileId: expect.any(String),
      descendantCount: 7,
    });
  });

  it('rejects a subtree over the page limit, telling a general user the limit but not the count', async () => {
    await insertPage('/reconcile-big', { descendantCount: 20 });
    const service = buildService({
      limits: { maxUserPages: 10, maxAdminPages: 10 },
    });

    const asUser = await service.submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-big',
      triggeredBy: { userId: newUserId(), isAdmin: false },
    });
    const asAdmin = await service.submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-big',
      triggeredBy: { userId: newUserId(), isAdmin: true },
    });

    expect(asUser).toEqual({
      status: 'rejected',
      reason: 'page-count-exceeds-user-limit',
      roleLimit: 10,
    });
    expect(asAdmin).toEqual({
      status: 'rejected',
      reason: 'page-count-exceeds-admin-limit',
      roleLimit: 10,
      descendantCount: 20,
    });
    expect(await VaultInstruction.countDocuments({})).toBe(0);
    // the history keeps the count for admins
    const records = await VaultReconcileLog.find({}).lean();
    expect(records.map((r) => r.descendantCount)).toEqual([20, 20]);
  });

  it('rejects a target type or path of the wrong kind without writing anything', async () => {
    await insertPage('/reconcile-t');
    const service = buildService();
    const triggeredBy = { userId: newUserId(), isAdmin: true };
    // the routes hand the request body over as it came
    const malformed: unknown[] = [
      { targetType: 'everything', targetPath: '/reconcile-t' },
      { targetType: 'sub-tree', targetPath: ['/reconcile-t'] },
    ];

    for (const body of malformed) {
      const result = await service.submit({
        ...(body as { targetType: 'sub-tree'; targetPath: string }),
        triggeredBy,
      });
      expect(result).toEqual({ status: 'rejected', reason: 'invalid-target' });
    }
    expect(await VaultInstruction.countDocuments({})).toBe(0);
    expect(await VaultReconcileLog.countDocuments({})).toBe(0);
  });

  it('rejects while bootstrap is not done', async () => {
    await insertPage('/reconcile-boot');

    const result = await buildService({ bootstrapState: 'running' }).submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-boot',
      triggeredBy: { userId: newUserId(), isAdmin: true },
    });

    expect(result).toEqual({
      status: 'rejected',
      reason: 'bootstrap-not-done',
    });
    expect(await VaultInstruction.countDocuments({})).toBe(0);
  });

  it('rejects without an acceptance record when the instruction cannot be written', async () => {
    await insertPage('/reconcile-w');

    const result = await buildService({
      writeInstruction: async () => false,
    }).submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-w',
      triggeredBy: { userId: newUserId(), isAdmin: false },
    });

    expect(result).toEqual({
      status: 'rejected',
      reason: 'instruction-write-failed',
    });
    expect(await VaultReconcileLog.countDocuments({})).toBe(0);
  });
});

describe('the root a general user may reconcile', () => {
  it("answers another user's only-me page exactly like a missing path, and records nothing", async () => {
    await insertPage('/reconcile-private', {
      grant: GRANT_OWNER,
      grantedUsers: [new mongoose.Types.ObjectId()],
      descendantCount: 9999,
    });
    const service = buildService();
    const triggeredBy = { userId: newUserId(), isAdmin: false };

    const hidden = await service.submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-private',
      triggeredBy,
    });
    const missing = await service.submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-missing',
      triggeredBy,
    });

    expect(hidden).toEqual({ status: 'rejected', reason: 'invalid-target' });
    expect(hidden).toEqual(missing);
    expect(await VaultReconcileLog.countDocuments({})).toBe(0);
    expect(await VaultInstruction.countDocuments({})).toBe(0);
  });

  it("accepts the user's own only-me page", async () => {
    const userId = newUserId();
    await insertPage('/reconcile-own', {
      grant: GRANT_OWNER,
      grantedUsers: [new mongoose.Types.ObjectId(userId)],
    });

    await expect(
      acceptOrFail(buildService(), '/reconcile-own', userId),
    ).resolves.toEqual(expect.any(String));
  });

  it('accepts a group page only for a member of the group', async () => {
    const groupId = new mongoose.Types.ObjectId();
    const member = newUserId();
    await mongoose.connection.collection('usergrouprelations').insertOne({
      relatedGroup: groupId,
      relatedUser: new mongoose.Types.ObjectId(member),
      createdAt: new Date(),
    });
    await insertPage('/reconcile-group', {
      grant: GRANT_USER_GROUP,
      grantedGroups: [{ type: 'UserGroup', item: groupId }],
    });
    const service = buildService({ limits: { maxSystem: 5 } });

    const asMember = await service.submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-group',
      triggeredBy: { userId: member, isAdmin: false },
    });
    const asOutsider = await service.submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-group',
      triggeredBy: { userId: newUserId(), isAdmin: false },
    });
    await mongoose.connection
      .collection('usergrouprelations')
      .deleteMany({ relatedGroup: groupId });

    expect(asMember.status).toBe('accepted');
    expect(asOutsider).toEqual({
      status: 'rejected',
      reason: 'invalid-target',
    });
  });

  it('lets an admin reconcile a page no one else may read', async () => {
    await insertPage('/reconcile-admin', {
      grant: GRANT_OWNER,
      grantedUsers: [new mongoose.Types.ObjectId()],
    });

    await expect(
      acceptOrFail(buildService(), '/reconcile-admin', newUserId(), true),
    ).resolves.toEqual(expect.any(String));
  });
});

describe('the concurrency limits, counted from the database', () => {
  beforeEach(async () => {
    await insertPage('/reconcile-c');
  });

  it('keeps counting an accepted reconcile across a restart', async () => {
    const userId = newUserId();
    await acceptOrFail(buildService(), '/reconcile-c', userId);

    const afterRestart = await buildService().submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-c',
      triggeredBy: { userId, isAdmin: false },
    });

    expect(afterRestart).toEqual({
      status: 'rejected',
      reason: 'user-concurrency-limit',
    });
    expect(await VaultInstruction.countDocuments({})).toBe(1);
  });

  it('counts the system-wide limit over all users, and lets an admin bypass it', async () => {
    await acceptOrFail(buildService(), '/reconcile-c', newUserId());
    await acceptOrFail(buildService(), '/reconcile-c', newUserId());

    const third = await buildService().submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-c',
      triggeredBy: { userId: newUserId(), isAdmin: false },
    });
    expect(third).toEqual({
      status: 'rejected',
      reason: 'system-concurrency-limit',
    });

    await expect(
      acceptOrFail(buildService(), '/reconcile-c', newUserId(), true),
    ).resolves.toEqual(expect.any(String));
    const noBypass = await buildService({
      limits: { adminBypass: false },
    }).submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-c',
      triggeredBy: { userId: newUserId(), isAdmin: true },
    });
    expect(noBypass).toEqual({
      status: 'rejected',
      reason: 'system-concurrency-limit',
    });
  });

  it('records a concurrency rejection without writing an instruction', async () => {
    const userId = newUserId();
    await acceptOrFail(buildService(), '/reconcile-c', userId);
    await buildService().submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-c',
      triggeredBy: { userId, isAdmin: false },
    });

    expect(await VaultInstruction.countDocuments({})).toBe(1);
    const rejected = await VaultReconcileLog.find({
      rejectReason: { $ne: null },
    }).lean();
    expect(rejected.map((r) => r.rejectReason)).toEqual([
      'user-concurrency-limit',
    ]);
  });

  it.each([
    ['its run finished', 'done'],
    ['its run was superseded by a rebuild', 'superseded'],
    ['its instruction was abandoned before a run started', 'abandoned'],
    ['its instruction was processed without a run record', 'processed'],
  ] as const)('frees the slot once %s', async (_label, outcome) => {
    const userId = newUserId();
    const runId = await acceptOrFail(buildService(), '/reconcile-c', userId);

    if (outcome === 'done') {
      await putRun(runId, { status: 'done' });
      await finishInstruction(runId, 'processed');
    } else if (outcome === 'superseded') {
      await putRun(runId, {
        status: 'failed',
        failure: { kind: 'error', message: 'superseded by a rebuild' },
      });
      await finishInstruction(runId, 'processed');
    } else {
      await finishInstruction(runId, outcome);
    }

    await expect(
      acceptOrFail(buildService(), '/reconcile-c', userId),
    ).resolves.toEqual(expect.any(String));
  });

  it('keeps the slot while the run is still running, even if its instruction is no longer pending', async () => {
    const userId = newUserId();
    const runId = await acceptOrFail(buildService(), '/reconcile-c', userId);
    await putRun(runId, { status: 'running' });
    await finishInstruction(runId, 'processed');

    const again = await buildService().submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-c',
      triggeredBy: { userId, isAdmin: false },
    });

    expect(again).toEqual({
      status: 'rejected',
      reason: 'user-concurrency-limit',
    });
  });

  it('keeps the slot while the instruction is pending, even if the run record already says done', async () => {
    const userId = newUserId();
    const runId = await acceptOrFail(buildService(), '/reconcile-c', userId);
    await putRun(runId, { status: 'done' });

    const again = await buildService().submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-c',
      triggeredBy: { userId, isAdmin: false },
    });

    expect(again).toEqual({
      status: 'rejected',
      reason: 'user-concurrency-limit',
    });
  });

  it('counts an unfinished reconcile however long ago it was accepted', async () => {
    const userId = newUserId();
    const runId = await acceptOrFail(buildService(), '/reconcile-c', userId);
    await VaultReconcileLog.updateOne(
      { reconcileId: runId },
      { $set: { triggeredAt: new Date(Date.now() - 31 * 86400 * 1000) } },
    );

    const again = await buildService().submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-c',
      triggeredBy: { userId, isAdmin: false },
    });

    expect(again).toEqual({
      status: 'rejected',
      reason: 'user-concurrency-limit',
    });
  });

  it('does not count system runs that have no acceptance record', async () => {
    await putRun('bootstrap-rebuild-run', { status: 'running' });
    await VaultInstruction.create({
      op: 'reconcile',
      payload: { runId: 'full-run', scope: { kind: 'all' }, maxPages: null },
    });

    await expect(
      acceptOrFail(buildService(), '/reconcile-c', newUserId()),
    ).resolves.toEqual(expect.any(String));
  });
});

describe('history', () => {
  it('shows a record written by the previous implementation with the state it recorded, and does not count it as running', async () => {
    await insertPage('/reconcile-h');
    const userId = newUserId();
    const completedAt = new Date();
    await mongoose.connection.collection('vault_reconcile_log').insertMany([
      {
        reconcileId: 'legacy-completed',
        triggeredAt: new Date(Date.now() - 2000),
        triggeredBy: {
          userId: new mongoose.Types.ObjectId(userId),
          isAdmin: false,
        },
        targetType: 'sub-tree',
        targetPath: '/reconcile-h',
        descendantCount: 2,
        processedCount: 3,
        status: 'completed',
        rejectReason: null,
        startedAt: new Date(Date.now() - 1500),
        completedAt,
        lastError: null,
      },
      {
        reconcileId: 'legacy-running',
        triggeredAt: new Date(Date.now() - 1000),
        triggeredBy: {
          userId: new mongoose.Types.ObjectId(userId),
          isAdmin: false,
        },
        targetType: 'page',
        targetPath: '/reconcile-h',
        descendantCount: 0,
        processedCount: 0,
        status: 'running',
        rejectReason: null,
        startedAt: new Date(),
        completedAt: null,
        lastError: null,
      },
    ]);
    const service = buildService();

    const history = await service.listHistory({ limit: 10 });

    const byId = new Map(history.map((e) => [e.reconcileId, e]));
    expect(byId.get('legacy-completed')).toMatchObject({
      status: 'completed',
      processedCount: 3,
      completedAt,
    });
    // nothing drives a legacy run any more
    expect(byId.get('legacy-running')).toMatchObject({ status: 'failed' });
    await expect(
      acceptOrFail(service, '/reconcile-h', userId),
    ).resolves.toEqual(expect.any(String));
  });

  it('joins each acceptance record with the state of its run, newest first', async () => {
    await insertPage('/reconcile-h', { descendantCount: 4 });
    const service = buildService({
      limits: { maxPerUser: 10, maxSystem: 10, maxUserPages: 2 },
    });
    const accept = () =>
      acceptOrFail(service, '/reconcile-h', newUserId(), true);

    const pending = await accept();
    const running = await accept();
    const done = await accept();
    const failed = await accept();
    const neverStarted = await accept();
    await service.submit({
      targetType: 'sub-tree',
      targetPath: '/reconcile-h',
      triggeredBy: { userId: newUserId(), isAdmin: false },
    });
    await putRun(running, { status: 'running', placedPageCount: 2 });
    await putRun(done, { status: 'done', placedPageCount: 5 });
    await finishInstruction(done, 'processed');
    await putRun(failed, {
      status: 'failed',
      failure: { kind: 'limit-exceeded' },
    });
    await finishInstruction(failed, 'processed');
    await finishInstruction(neverStarted, 'abandoned');

    const history = await service.listHistory({ limit: 10 });

    expect(history).toHaveLength(6);
    const byId = new Map(history.map((e) => [e.reconcileId, e]));
    expect(byId.get(pending)).toMatchObject({
      status: 'pending',
      processedCount: 0,
      descendantCount: 4,
      targetPath: '/reconcile-h',
    });
    expect(byId.get(running)).toMatchObject({
      status: 'running',
      processedCount: 2,
    });
    expect(byId.get(running)?.startedAt).toBeInstanceOf(Date);
    expect(byId.get(done)).toMatchObject({
      status: 'completed',
      processedCount: 5,
    });
    expect(byId.get(done)?.completedAt).toBeInstanceOf(Date);
    expect(byId.get(failed)).toMatchObject({
      status: 'failed',
      lastError: 'limit-exceeded',
    });
    expect(byId.get(neverStarted)).toMatchObject({ status: 'failed' });
    expect(byId.get(neverStarted)?.lastError).toEqual(expect.any(String));
    expect(history[0]).toMatchObject({
      status: 'rejected',
      rejectReason: 'page-count-exceeds-user-limit',
    });
    expect(history[history.length - 1].reconcileId).toBe(pending);
  });

  it('pages through the records', async () => {
    await insertPage('/reconcile-h');
    const service = buildService({ limits: { maxPerUser: 10, maxSystem: 10 } });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      ids.push(await acceptOrFail(service, '/reconcile-h', newUserId()));
    }

    const page = await service.listHistory({ limit: 1, offset: 1 });

    expect(page.map((e) => e.reconcileId)).toEqual([ids[1]]);
  });
});
