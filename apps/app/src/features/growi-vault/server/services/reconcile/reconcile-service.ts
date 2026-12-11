/**
 * The acceptance gate of a manual reconcile. On acceptance it writes a
 * `reconcile` instruction for vault-manager and an acceptance record; the run
 * itself, its state and its counts belong to vault-manager.
 *
 * Gate order: bootstrap → root page → page-count limit → concurrency limits →
 * instruction write.
 */

import crypto from 'node:crypto';
import type {
  VaultInstruction,
  VaultReconcileScope,
} from '@growi/core/dist/interfaces/vault';

import loggerFactory from '~/utils/logger';

import type {
  HistoryStore,
  ReconcileLogEntry,
  ReconcileRejectReason,
  ReconcileTargetType,
} from './reconcile-history-store';
import type { ReconcileTargetFinder } from './reconcile-target';

const logger = loggerFactory(
  'growi:features:growi-vault:service:reconcile:service',
);

const ACTION_RECONCILE_REJECTED = 'vault.reconcile.rejected';

export type { ReconcileLogEntry, ReconcileRejectReason, ReconcileTargetType };

export interface ReconcileRequest {
  readonly targetType: ReconcileTargetType;
  readonly targetPath: string;
  readonly triggeredBy: {
    readonly userId: string;
    readonly isAdmin: boolean;
  };
}

/**
 * `descendantCount` is present for admins only: a general user must not learn
 * how many pages lie under the root (req 8.6).
 */
export type ReconcileSubmitResult =
  | {
      readonly status: 'accepted';
      readonly reconcileId: string;
      readonly descendantCount?: number;
    }
  | {
      readonly status: 'rejected';
      readonly reason: ReconcileRejectReason;
      readonly descendantCount?: number;
      readonly roleLimit?: number;
    };

export interface VaultReconcileService {
  submit(request: ReconcileRequest): Promise<ReconcileSubmitResult>;
  listHistory(opts: {
    limit?: number;
    offset?: number;
  }): Promise<readonly ReconcileLogEntry[]>;
  stop(): Promise<void>;
}

/** Minimal slice of VaultResilienceLayer used by ReconcileService. */
export interface ReconcileResilienceLayer {
  getStatus(): Promise<{ bootstrap: { state: string } }>;
}

type CreateActivity = (data: {
  action: string;
  user: null;
  ip: string;
  data?: Record<string, unknown>;
}) => Promise<unknown>;

export interface ReconcileConfigManager {
  getConfig(key: 'app:vaultReconcileMaxPagesPerUserRequest'): number;
  getConfig(key: 'app:vaultReconcileMaxPagesPerAdminRequest'): number;
  getConfig(key: 'app:vaultReconcileMaxConcurrentPerUser'): number;
  getConfig(key: 'app:vaultReconcileMaxConcurrentSystem'): number;
  getConfig(key: 'app:vaultReconcileAdminBypassCapacityLimit'): boolean;
  getConfig(key: 'app:vaultReconcileRejectWhenBootstrapNotDone'): boolean;
}

export interface VaultReconcileServiceDeps {
  targetFinder: ReconcileTargetFinder;
  historyStore: HistoryStore;
  /** Resolves false when the write failed even after its retry. */
  writeInstruction: (instruction: VaultInstruction) => Promise<boolean>;
  resilienceLayer: ReconcileResilienceLayer;
  configManager: ReconcileConfigManager;
  createActivity?: CreateActivity;
}

const isTargetType = (value: unknown): value is ReconcileTargetType =>
  value === 'page' || value === 'sub-tree';

const toScope = (
  targetType: ReconcileTargetType,
  pagePath: string,
): VaultReconcileScope =>
  targetType === 'page'
    ? { kind: 'page', pagePath }
    : { kind: 'subtree', pagePath };

export function createVaultReconcileService(
  deps: VaultReconcileServiceDeps,
): VaultReconcileService {
  const {
    targetFinder,
    historyStore,
    writeInstruction,
    resilienceLayer,
    configManager,
    createActivity,
  } = deps;

  async function emitRejectedAudit(
    reconcileId: string,
    reason: ReconcileRejectReason,
    data?: Record<string, unknown>,
  ): Promise<void> {
    if (createActivity == null) return;
    await createActivity({
      action: ACTION_RECONCILE_REJECTED,
      user: null,
      ip: '0.0.0.0',
      data: { reconcileId, reason, ...data },
    });
  }

  async function checkConcurrency(
    userId: string,
    isAdmin: boolean,
  ): Promise<
    'user-concurrency-limit' | 'system-concurrency-limit' | undefined
  > {
    const { byUser, total } = await historyStore.countUnfinished(userId);
    if (
      byUser >=
      configManager.getConfig('app:vaultReconcileMaxConcurrentPerUser')
    ) {
      return 'user-concurrency-limit';
    }
    const bypassSystemLimit =
      isAdmin &&
      configManager.getConfig('app:vaultReconcileAdminBypassCapacityLimit');
    if (
      !bypassSystemLimit &&
      total >= configManager.getConfig('app:vaultReconcileMaxConcurrentSystem')
    ) {
      return 'system-concurrency-limit';
    }
    return undefined;
  }

  async function submit(
    request: ReconcileRequest,
  ): Promise<ReconcileSubmitResult> {
    const { targetType, targetPath, triggeredBy } = request;
    const { userId, isAdmin } = triggeredBy;

    // The routes pass the request body through unvalidated.
    if (!isTargetType(targetType) || typeof targetPath !== 'string') {
      return { status: 'rejected', reason: 'invalid-target' };
    }

    if (
      configManager.getConfig('app:vaultReconcileRejectWhenBootstrapNotDone')
    ) {
      const resilienceStatus = await resilienceLayer.getStatus();
      if (resilienceStatus.bootstrap.state !== 'done') {
        return { status: 'rejected', reason: 'bootstrap-not-done' };
      }
    }

    const target = await targetFinder.findReconcilableTarget(
      targetPath,
      userId,
      isAdmin,
    );
    if (target == null) {
      return { status: 'rejected', reason: 'invalid-target' };
    }
    const { descendantCount } = target;
    const countForAdmin = isAdmin ? { descendantCount } : {};

    const reconcileId = crypto.randomUUID();
    const recordRejection = async (
      rejectReason: ReconcileRejectReason,
      auditData?: Record<string, unknown>,
    ): Promise<void> => {
      await historyStore.create({
        reconcileId,
        triggeredBy,
        targetType,
        targetPath,
        descendantCount,
        rejectReason,
        triggeredAt: new Date(),
      });
      await emitRejectedAudit(reconcileId, rejectReason, auditData);
    };

    const roleLimit = isAdmin
      ? configManager.getConfig('app:vaultReconcileMaxPagesPerAdminRequest')
      : configManager.getConfig('app:vaultReconcileMaxPagesPerUserRequest');
    const plannedPageCount = targetType === 'page' ? 1 : 1 + descendantCount;
    if (plannedPageCount > roleLimit) {
      const reason = isAdmin
        ? 'page-count-exceeds-admin-limit'
        : 'page-count-exceeds-user-limit';
      await recordRejection(reason, { descendantCount, roleLimit });
      return { status: 'rejected', reason, roleLimit, ...countForAdmin };
    }

    const concurrencyRejection = await checkConcurrency(userId, isAdmin);
    if (concurrencyRejection != null) {
      await recordRejection(concurrencyRejection);
      return { status: 'rejected', reason: concurrencyRejection };
    }

    const written = await writeInstruction({
      op: 'reconcile',
      payload: {
        runId: reconcileId,
        scope: toScope(targetType, targetPath),
        maxPages: roleLimit,
      },
    });
    if (!written) {
      await emitRejectedAudit(reconcileId, 'instruction-write-failed');
      return { status: 'rejected', reason: 'instruction-write-failed' };
    }

    await historyStore.create({
      reconcileId,
      triggeredBy,
      targetType,
      targetPath,
      descendantCount,
      rejectReason: null,
      triggeredAt: new Date(),
    });

    return { status: 'accepted', reconcileId, ...countForAdmin };
  }

  function listHistory(opts: {
    limit?: number;
    offset?: number;
  }): Promise<readonly ReconcileLogEntry[]> {
    return historyStore.listRecent({
      limit: opts.limit ?? 20,
      offset: opts.offset,
    });
  }

  function stop(): Promise<void> {
    logger.info('VaultReconcileService: stop() called');
    return Promise.resolve();
  }

  return { submit, listHistory, stop };
}
