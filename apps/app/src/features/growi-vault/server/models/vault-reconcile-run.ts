import type {
  VaultReconcileRunFailure,
  VaultReconcileRunView,
  VaultReconcileScope,
} from '@growi/core/dist/interfaces/vault';
import type { Model } from 'mongoose';
import { Schema } from 'mongoose';

import { getOrCreateModel } from '~/server/util/mongoose-utils';

/** A run as vault-manager stores it; `_id` is the runId. */
interface IVaultReconcileRun {
  _id: string;
  scope: VaultReconcileScope;
  isRebuild: boolean;
  status: 'running' | 'done' | 'failed';
  placedPageCount: number;
  startedAt: Date;
  completedAt: Date | null;
  failure: VaultReconcileRunFailure | null;
}

export interface VaultReconcileRunModel extends Model<IVaultReconcileRun> {
  findByRunId(runId: string): Promise<VaultReconcileRunView | null>;
  findByRunIds(runIds: readonly string[]): Promise<VaultReconcileRunView[]>;
  /** The newest run that is neither a rebuild nor limited to a subtree or a page. */
  findLatestFullRun(): Promise<VaultReconcileRunView | null>;
}

const scopeSchema = new Schema(
  {
    kind: { type: String, required: true },
    pagePath: { type: String },
  },
  { _id: false },
);

const failureSchema = new Schema(
  {
    kind: { type: String, required: true },
    message: { type: String },
  },
  { _id: false },
);

/**
 * vault-manager owns the vault_reconcile_runs collection: it writes the runs,
 * creates the indexes, and expires old ones. apps/app only reads it, so this
 * model neither creates the collection nor its indexes.
 */
const vaultReconcileRunSchema = new Schema<
  IVaultReconcileRun,
  VaultReconcileRunModel
>(
  {
    _id: { type: String },
    scope: { type: scopeSchema, required: true },
    isRebuild: { type: Boolean, required: true },
    status: { type: String, required: true },
    placedPageCount: { type: Number, default: 0 },
    startedAt: { type: Date, required: true },
    completedAt: { type: Date, default: null },
    failure: { type: failureSchema, default: null },
  },
  {
    collection: 'vault_reconcile_runs',
    versionKey: false,
    timestamps: false,
    autoCreate: false,
    autoIndex: false,
  },
);

const toView = (doc: IVaultReconcileRun): VaultReconcileRunView => {
  const common = {
    runId: doc._id,
    scope: doc.scope,
    isRebuild: doc.isRebuild,
    placedPageCount: doc.placedPageCount,
    startedAt: doc.startedAt,
  };
  if (doc.status === 'running' || doc.completedAt == null) {
    return { ...common, status: 'running' };
  }
  if (doc.status === 'done') {
    return { ...common, status: 'done', completedAt: doc.completedAt };
  }
  return {
    ...common,
    status: 'failed',
    completedAt: doc.completedAt,
    // vault-manager always writes the failure together with the failed status
    failure: doc.failure ?? { kind: 'error', message: 'failure not recorded' },
  };
};

vaultReconcileRunSchema.statics.findByRunId = async function (
  this: VaultReconcileRunModel,
  runId: string,
): Promise<VaultReconcileRunView | null> {
  const doc = await this.findById(runId).lean<IVaultReconcileRun>().exec();
  return doc == null ? null : toView(doc);
};

vaultReconcileRunSchema.statics.findByRunIds = async function (
  this: VaultReconcileRunModel,
  runIds: readonly string[],
): Promise<VaultReconcileRunView[]> {
  if (runIds.length === 0) {
    return [];
  }
  const docs = await this.find({ _id: { $in: [...runIds] } })
    .lean<IVaultReconcileRun[]>()
    .exec();
  return docs.map(toView);
};

vaultReconcileRunSchema.statics.findLatestFullRun = async function (
  this: VaultReconcileRunModel,
): Promise<VaultReconcileRunView | null> {
  const doc = await this.findOne({ isRebuild: false, 'scope.kind': 'all' })
    .sort({ startedAt: -1 })
    .lean<IVaultReconcileRun>()
    .exec();
  return doc == null ? null : toView(doc);
};

export const VaultReconcileRun = getOrCreateModel<
  IVaultReconcileRun,
  VaultReconcileRunModel
>('VaultReconcileRun', vaultReconcileRunSchema);
