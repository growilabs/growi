import type mongoose from 'mongoose';
import type { Document, Model } from 'mongoose';
import { Schema } from 'mongoose';

import { getOrCreateModel } from '~/server/util/mongoose-utils';

/** Retention period for vault_reconcile_log documents in seconds (30 days). */
export const RECONCILE_LOG_TTL_SECONDS = 30 * 86400;

/** The two target scope kinds that reconcile accepts. */
export type ReconcileTargetType = 'page' | 'sub-tree';

/** Why a reconcile request was refused. */
export type ReconcileRejectReason =
  | 'invalid-target'
  | 'bootstrap-not-done'
  | 'page-count-exceeds-user-limit'
  | 'page-count-exceeds-admin-limit'
  | 'user-concurrency-limit'
  | 'system-concurrency-limit'
  | 'instruction-write-failed';

/**
 * One acceptance record: who asked to reconcile what, and whether it was
 * refused. The run's state and counts live in vault-manager's run record
 * (`vault_reconcile_runs`), keyed by the same id.
 *
 * Documents written before this shape also carry status / processedCount /
 * startedAt / completedAt / lastError; only the history reads them, for a run
 * that has no run record.
 */
export interface IVaultReconcileLog {
  /**
   * UUID issued at submit time. For an accepted request it is also the runId
   * of its reconcile instruction. Kept under this name because of the unique
   * index existing documents already have.
   */
  reconcileId: string;

  /** Time the request was received. Used as the TTL retention anchor. */
  triggeredAt: Date;

  triggeredBy: {
    userId: mongoose.Types.ObjectId;
    /** Snapshot of the user's admin status at trigger time. */
    isAdmin: boolean;
  };

  targetType: ReconcileTargetType;

  /** The page path (single page) or path prefix (sub-tree) being reconciled. */
  targetPath: string;

  /** The target page's descendantCount at accept time; null only in old documents. */
  descendantCount: number | null;

  /** Null when the request was accepted. */
  rejectReason: ReconcileRejectReason | null;
}

export interface VaultReconcileLogDocument
  extends IVaultReconcileLog,
    Document {}

export interface VaultReconcileLogModel
  extends Model<VaultReconcileLogDocument> {}

const triggeredBySchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    isAdmin: { type: Boolean, required: true },
  },
  { _id: false },
);

const vaultReconcileLogSchema = new Schema<
  VaultReconcileLogDocument,
  VaultReconcileLogModel
>(
  {
    reconcileId: { type: String, required: true },
    triggeredAt: { type: Date, required: true, default: () => new Date() },
    triggeredBy: { type: triggeredBySchema, required: true },
    targetType: {
      type: String,
      enum: ['page', 'sub-tree'] satisfies ReconcileTargetType[],
      required: true,
    },
    targetPath: { type: String, required: true },
    descendantCount: { type: Number, default: null },
    rejectReason: { type: String, default: null },
  },
  {
    collection: 'vault_reconcile_log',
    timestamps: false,
  },
);

vaultReconcileLogSchema.index({ reconcileId: 1 }, { unique: true });

vaultReconcileLogSchema.index(
  { triggeredAt: 1 },
  { expireAfterSeconds: RECONCILE_LOG_TTL_SECONDS },
);

vaultReconcileLogSchema.index({ 'triggeredBy.userId': 1, triggeredAt: -1 });

export const VaultReconcileLog = getOrCreateModel<
  VaultReconcileLogDocument,
  VaultReconcileLogModel
>('VaultReconcileLog', vaultReconcileLogSchema);
