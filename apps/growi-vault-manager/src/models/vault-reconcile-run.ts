import type {
  VaultReconcileRunFailure,
  VaultReconcileRunState,
  VaultReconcileRunView,
  VaultReconcileScope,
} from '@growi/core/dist/interfaces/vault';
import mongoose, { type Model, Schema } from 'mongoose';

// ---- Interfaces ----

type RunStatus = VaultReconcileRunState['status'];

/** A run as stored; `_id` is the runId. */
interface IVaultReconcileRun {
  readonly _id: string;
  readonly scope: VaultReconcileScope;
  readonly isRebuild: boolean;
  readonly maxPages: number | null;
  readonly status: RunStatus;
  readonly afterId: string | null;
  readonly wiped: boolean;
  readonly placedPageCount: number;
  readonly startedAt: Date;
  readonly completedAt: Date | null;
  readonly failure: VaultReconcileRunFailure | null;
}

/** What a reconcile step needs to resume a run, on top of what apps/app shows. */
export type VaultReconcileRunRecord = VaultReconcileRunView & {
  readonly maxPages: number | null;
  readonly afterId: string | null;
  readonly wiped: boolean;
};

export type VaultReconcileRunEndState = Exclude<
  VaultReconcileRunState,
  { readonly status: 'running' }
>;

export interface IVaultReconcileRunModel extends Model<IVaultReconcileRun> {
  /** Creates the run, or reads it as it is when `runId` already exists. */
  startOrLoad(
    runId: string,
    scope: VaultReconcileScope,
    isRebuild: boolean,
    maxPages: number | null,
  ): Promise<VaultReconcileRunRecord>;

  /** Moves a running run's position to `afterId` and counts the pages placed since. */
  advance(runId: string, afterId: string, placedDelta: number): Promise<void>;

  /** Records that a rebuild run has wiped the vault. */
  markWiped(runId: string): Promise<void>;

  /** Ends a running run; a run that has already ended keeps its outcome. */
  finish(runId: string, state: VaultReconcileRunEndState): Promise<void>;
}

// ---- Schema ----

const scopeSchema = new Schema(
  {
    kind: {
      type: String,
      enum: ['all', 'subtree', 'page'] satisfies VaultReconcileScope['kind'][],
      required: true,
    },
    pagePath: { type: String },
  },
  { _id: false },
);

const failureSchema = new Schema(
  {
    kind: {
      type: String,
      enum: [
        'limit-exceeded',
        'rebuild-required',
        'error',
      ] satisfies VaultReconcileRunFailure['kind'][],
      required: true,
    },
    message: { type: String },
  },
  { _id: false },
);

const vaultReconcileRunSchema = new Schema<
  IVaultReconcileRun,
  IVaultReconcileRunModel
>(
  {
    _id: { type: String },
    scope: { type: scopeSchema, required: true },
    isRebuild: { type: Boolean, required: true },
    maxPages: { type: Number, default: null },
    status: {
      type: String,
      enum: ['running', 'done', 'failed'] satisfies RunStatus[],
      required: true,
    },
    afterId: { type: String, default: null },
    wiped: { type: Boolean, default: false },
    placedPageCount: { type: Number, default: 0 },
    startedAt: { type: Date, required: true },
    completedAt: { type: Date, default: null },
    failure: { type: failureSchema, default: null },
  },
  {
    collection: 'vault_reconcile_runs',
    versionKey: false,
    timestamps: false,
  },
);

// ---- Indexes ----

/** The latest run of a kind, for the admin page (e.g. the last full reconcile). */
vaultReconcileRunSchema.index({ isRebuild: 1, 'scope.kind': 1, startedAt: -1 });

/** Ended runs expire 30 days after completion; running ones (completedAt null) never do. */
vaultReconcileRunSchema.index(
  { completedAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 30 },
);

// ---- Static implementations ----

function toState(doc: IVaultReconcileRun): VaultReconcileRunState {
  if (doc.status === 'running' || doc.completedAt == null) {
    return { status: 'running' };
  }
  if (doc.status === 'done') {
    return { status: 'done', completedAt: doc.completedAt };
  }
  return {
    status: 'failed',
    completedAt: doc.completedAt,
    // finish() always writes the failure with a failed status
    failure: doc.failure ?? { kind: 'error', message: 'failure not recorded' },
  };
}

function toRecord(doc: IVaultReconcileRun): VaultReconcileRunRecord {
  return {
    ...toState(doc),
    runId: doc._id,
    scope: doc.scope,
    isRebuild: doc.isRebuild,
    maxPages: doc.maxPages ?? null,
    afterId: doc.afterId ?? null,
    wiped: doc.wiped,
    placedPageCount: doc.placedPageCount,
    startedAt: doc.startedAt,
  };
}

vaultReconcileRunSchema.statics.startOrLoad = async function (
  this: IVaultReconcileRunModel,
  runId: string,
  scope: VaultReconcileScope,
  isRebuild: boolean,
  maxPages: number | null,
): Promise<VaultReconcileRunRecord> {
  const doc = await this.findOneAndUpdate(
    { _id: runId },
    {
      $setOnInsert: {
        scope,
        isRebuild,
        maxPages,
        status: 'running',
        afterId: null,
        wiped: false,
        placedPageCount: 0,
        startedAt: new Date(),
        completedAt: null,
        failure: null,
      },
    },
    { upsert: true, new: true },
  )
    .lean<IVaultReconcileRun>()
    .exec();
  return toRecord(doc);
};

vaultReconcileRunSchema.statics.advance = async function (
  this: IVaultReconcileRunModel,
  runId: string,
  afterId: string,
  placedDelta: number,
): Promise<void> {
  await this.updateOne(
    { _id: runId, status: 'running' },
    { $set: { afterId }, $inc: { placedPageCount: placedDelta } },
  );
};

vaultReconcileRunSchema.statics.markWiped = async function (
  this: IVaultReconcileRunModel,
  runId: string,
): Promise<void> {
  await this.updateOne({ _id: runId }, { $set: { wiped: true } });
};

vaultReconcileRunSchema.statics.finish = async function (
  this: IVaultReconcileRunModel,
  runId: string,
  state: VaultReconcileRunEndState,
): Promise<void> {
  await this.updateOne(
    { _id: runId, status: 'running' },
    {
      $set: {
        status: state.status,
        completedAt: state.completedAt,
        failure: state.status === 'failed' ? state.failure : null,
      },
    },
  );
};

// ---- Model export ----

/**
 * Mongoose model for the vault_reconcile_runs collection.
 * vault-manager is the only writer; apps/app reads it.
 */
export const VaultReconcileRunModel = mongoose.model<
  IVaultReconcileRun,
  IVaultReconcileRunModel
>('VaultReconcileRun', vaultReconcileRunSchema);
