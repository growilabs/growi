/**
 * Reads and writes the manual reconcile history: the acceptance records in
 * vault_reconcile_log, joined with the run records vault-manager keeps in
 * vault_reconcile_runs and the reconcile instructions still waiting in
 * vault_instructions.
 */

import type { VaultReconcileRunView } from '@growi/core/dist/interfaces/vault';

import type { VaultInstructionModel } from '~/features/growi-vault/server/models/vault-instruction';
import type {
  IVaultReconcileLog,
  ReconcileRejectReason,
  ReconcileTargetType,
  VaultReconcileLogModel,
} from '~/features/growi-vault/server/models/vault-reconcile-log';
import type { VaultReconcileRunModel } from '~/features/growi-vault/server/models/vault-reconcile-run';

export type { ReconcileRejectReason, ReconcileTargetType };

/** One history row: the acceptance record and the state of its run. */
export interface ReconcileLogEntry {
  readonly reconcileId: string;
  readonly triggeredBy: { userId: string; isAdmin: boolean };
  readonly targetType: ReconcileTargetType;
  readonly targetPath: string;
  readonly descendantCount: number | null;
  readonly processedCount: number;
  readonly status: 'pending' | 'running' | 'completed' | 'failed' | 'rejected';
  readonly rejectReason?: ReconcileRejectReason;
  readonly triggeredAt: Date;
  readonly startedAt?: Date;
  readonly completedAt?: Date;
  readonly lastError?: string;
}

export interface ReconcileAcceptanceRecord {
  readonly reconcileId: string;
  readonly triggeredBy: { readonly userId: string; readonly isAdmin: boolean };
  readonly targetType: ReconcileTargetType;
  readonly targetPath: string;
  readonly descendantCount: number;
  readonly rejectReason: ReconcileRejectReason | null;
  readonly triggeredAt: Date;
}

export interface UnfinishedReconcileCount {
  readonly byUser: number;
  readonly total: number;
}

export interface HistoryStore {
  create(record: ReconcileAcceptanceRecord): Promise<void>;
  /** Accepted reconciles whose run is running or whose instruction is still pending. */
  countUnfinished(userId: string): Promise<UnfinishedReconcileCount>;
  /** Newest first. */
  listRecent(opts: {
    limit: number;
    offset?: number;
  }): Promise<readonly ReconcileLogEntry[]>;
}

export interface HistoryStoreDeps {
  vaultReconcileLog: Pick<VaultReconcileLogModel, 'create' | 'find'>;
  vaultReconcileRun: Pick<VaultReconcileRunModel, 'findByRunIds' | 'find'>;
  vaultInstruction: Pick<VaultInstructionModel, 'find'>;
}

/** What is known about the run of one accepted request. */
interface RunProgress {
  readonly run: VaultReconcileRunView | undefined;
  readonly instructionPending: boolean;
}

/**
 * An accepted reconcile is unfinished while its run record is running or its
 * reconcile instruction is still waiting in the queue (research.md P15).
 */
const RUNNING_RUN = { status: 'running' } as const;
const PENDING_RECONCILE_INSTRUCTION = {
  op: 'reconcile',
  processedAt: null,
  abandonedAt: null,
} as const;

/** A run without a run record and without a pending instruction never started (or its instruction was malformed). */
const NOT_STARTED_ERROR = 'not-started';

/** What the previous implementation's orchestrator wrote on its own runs; only old documents carry it. */
const LEGACY_INTERRUPTED_ERROR = 'process-restarted';

interface LegacyRunFields {
  readonly status?: 'pending' | 'running' | 'completed' | 'failed' | 'rejected';
  readonly processedCount?: number;
  readonly startedAt?: Date | null;
  readonly completedAt?: Date | null;
  readonly lastError?: string | null;
}

type LogRow = Pick<
  IVaultReconcileLog,
  | 'reconcileId'
  | 'triggeredAt'
  | 'triggeredBy'
  | 'targetType'
  | 'targetPath'
  | 'descendantCount'
  | 'rejectReason'
> &
  LegacyRunFields;

type EntryCommon = Pick<
  ReconcileLogEntry,
  | 'reconcileId'
  | 'triggeredBy'
  | 'targetType'
  | 'targetPath'
  | 'descendantCount'
  | 'triggeredAt'
>;

/** A run of the previous implementation: nothing drives one that had not finished any more. */
const toLegacyEntry = (common: EntryCommon, row: LogRow): ReconcileLogEntry => {
  const recorded = {
    ...common,
    processedCount: row.processedCount ?? 0,
    startedAt: row.startedAt ?? undefined,
    completedAt: row.completedAt ?? undefined,
  };
  if (row.status === 'completed') {
    return { ...recorded, status: 'completed' };
  }
  return {
    ...recorded,
    status: 'failed',
    lastError:
      row.status === 'failed'
        ? (row.lastError ?? undefined)
        : LEGACY_INTERRUPTED_ERROR,
  };
};

const toEntry = (row: LogRow, progress: RunProgress): ReconcileLogEntry => {
  const common = {
    reconcileId: row.reconcileId,
    triggeredBy: {
      userId: String(row.triggeredBy.userId),
      isAdmin: row.triggeredBy.isAdmin,
    },
    targetType: row.targetType,
    targetPath: row.targetPath,
    descendantCount: row.descendantCount ?? null,
    triggeredAt: row.triggeredAt,
  };
  if (row.rejectReason != null) {
    return {
      ...common,
      processedCount: 0,
      status: 'rejected',
      rejectReason: row.rejectReason,
    };
  }
  const { run } = progress;
  if (run == null) {
    if (progress.instructionPending) {
      return { ...common, processedCount: 0, status: 'pending' };
    }
    if (row.status != null) {
      return toLegacyEntry(common, row);
    }
    return {
      ...common,
      processedCount: 0,
      status: 'failed',
      lastError: NOT_STARTED_ERROR,
    };
  }
  const started = {
    ...common,
    processedCount: run.placedPageCount,
    startedAt: run.startedAt,
  };
  switch (run.status) {
    case 'running':
      return { ...started, status: 'running' };
    case 'done':
      return { ...started, status: 'completed', completedAt: run.completedAt };
    case 'failed':
      return {
        ...started,
        status: 'failed',
        completedAt: run.completedAt,
        lastError:
          run.failure.kind === 'error' ? run.failure.message : run.failure.kind,
      };
  }
};

export function createHistoryStore(deps: HistoryStoreDeps): HistoryStore {
  const { vaultReconcileLog, vaultReconcileRun, vaultInstruction } = deps;

  async function loadProgress(
    runIds: readonly string[],
  ): Promise<Map<string, RunProgress>> {
    if (runIds.length === 0) {
      return new Map();
    }
    const [runs, pendingInstructions] = await Promise.all([
      vaultReconcileRun.findByRunIds(runIds),
      vaultInstruction
        .find(
          {
            ...PENDING_RECONCILE_INSTRUCTION,
            'payload.runId': { $in: [...runIds] },
          },
          { 'payload.runId': 1 },
        )
        .lean(),
    ]);
    const runById = new Map(runs.map((run) => [run.runId, run]));
    const pending = new Set(pendingInstructions.map((i) => i.payload.runId));
    return new Map(
      runIds.map((runId) => [
        runId,
        { run: runById.get(runId), instructionPending: pending.has(runId) },
      ]),
    );
  }

  return {
    async create(record) {
      await vaultReconcileLog.create({ ...record });
    },

    async countUnfinished(userId) {
      // Start from the running work, which is small, rather than from the
      // acceptance records; runs and instructions of system reconciles have no
      // acceptance record and drop out of the count below.
      const [runningRuns, pendingInstructions] = await Promise.all([
        vaultReconcileRun
          .find(RUNNING_RUN, { _id: 1 })
          .lean<{ _id: string }[]>(),
        vaultInstruction
          .find(PENDING_RECONCILE_INSTRUCTION, { 'payload.runId': 1 })
          .lean(),
      ]);
      const runIds = new Set<string>(runningRuns.map((r) => r._id));
      for (const instruction of pendingInstructions) {
        if (instruction.payload.runId != null) {
          runIds.add(instruction.payload.runId);
        }
      }
      if (runIds.size === 0) {
        return { byUser: 0, total: 0 };
      }

      const unfinished = await vaultReconcileLog
        .find(
          { reconcileId: { $in: [...runIds] }, rejectReason: null },
          { 'triggeredBy.userId': 1 },
        )
        .lean<Pick<IVaultReconcileLog, 'triggeredBy'>[]>();
      return {
        byUser: unfinished.filter(
          (r) => String(r.triggeredBy.userId) === userId,
        ).length,
        total: unfinished.length,
      };
    },

    async listRecent({ limit, offset = 0 }) {
      const rows = await vaultReconcileLog
        .find({})
        // _id breaks ties between records written in the same millisecond
        .sort({ triggeredAt: -1, _id: -1 })
        .skip(offset)
        .limit(limit)
        .lean<LogRow[]>();
      const progress = await loadProgress(
        rows.filter((r) => r.rejectReason == null).map((r) => r.reconcileId),
      );
      return rows.map((row) =>
        toEntry(
          row,
          progress.get(row.reconcileId) ?? {
            run: undefined,
            instructionPending: false,
          },
        ),
      );
    },
  };
}
