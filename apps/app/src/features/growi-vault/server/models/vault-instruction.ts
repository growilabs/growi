import {
  LEGACY_VAULT_INSTRUCTION_OPS,
  type LegacyVaultInstructionOp,
  VAULT_INSTRUCTION_OPS,
  type VaultInstructionDoc,
  type VaultInstructionOp,
  type VaultInstructionPayload,
  type VaultReconcileScope,
} from '@growi/core/dist/interfaces/vault';
import type { Document, Model } from 'mongoose';
import mongoose, { Schema } from 'mongoose';

import { getOrCreateModel } from '~/server/util/mongoose-utils';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Mongoose document type for vault_instructions collection.
 * apps/app is the write owner of this collection.
 * vault-manager reads documents and updates processedAt.
 *
 * Note: _id is typed as mongoose.Types.ObjectId (not string) because Mongoose
 * stores it as an ObjectId at runtime. The VaultInstructionDoc interface from
 * @growi/core uses string for cross-package portability (serialised form).
 */
export interface VaultInstructionDocument
  extends Omit<VaultInstructionDoc, '_id' | 'op' | 'payload'>,
    Document {
  _id: mongoose.Types.ObjectId;
  op: LegacyVaultInstructionOp | VaultInstructionOp;
  payload: StoredPayload;
}

export interface VaultInstructionModel extends Model<VaultInstructionDocument> {
  /**
   * The run ids of the `op` instructions still waiting for vault-manager
   * (neither processed nor abandoned), limited to `runIds` and, for
   * `reconcile`, to a scope kind when given.
   */
  findPendingRunIds(
    op: 'reconcile' | 'rebuild',
    runIds?: readonly string[],
    filter?: { scopeKind?: VaultReconcileScope['kind'] },
  ): Promise<string[]>;
}

/**
 * Sub-schema for the entries array used in bulk-upsert instructions.
 * Each entry identifies a single page to be synced.
 */
const bulkUpsertEntrySchema = new Schema(
  {
    pageId: { type: String, required: true },
    pagePath: { type: String, required: true },
    revisionId: { type: String, required: true },
  },
  { _id: false },
);

const reconcileScopeSchema = new Schema<VaultReconcileScope>(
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

/** The fields of every payload shape, legacy and placement, in one document. */
type StoredPayload = VaultInstructionPayload & {
  pageIds?: string[];
  runId?: string;
  scope?: VaultReconcileScope;
  /** null for system runs. */
  maxPages?: number | null;
};

/**
 * Sub-schema for the payload embedded in each vault instruction.
 * All fields are optional — the applicable subset depends on the op type.
 */
const payloadSchema = new Schema<StoredPayload>(
  {
    /** Target namespace; undefined when op === 'reset-all'. */
    namespace: { type: String },
    /** Affected page identifier (upsert / remove). */
    pageId: { type: String },
    /** Affected page path (upsert / remove). */
    pagePath: { type: String },
    /** Revision to sync (upsert). */
    revisionId: { type: String },
    /** Entries for bulk-upsert instructions. */
    entries: { type: [bulkUpsertEntrySchema], default: undefined },
    /** Old path prefix for rename-prefix instructions. */
    oldPrefix: { type: String },
    /** New path prefix for rename-prefix instructions. */
    newPrefix: { type: String },
    // Placement ops; no defaults, so a payload carries only what was written.
    pageIds: { type: [String], default: undefined },
    runId: { type: String },
    scope: { type: reconcileScopeSchema, default: undefined },
    maxPages: { type: Number },
  },
  { _id: false },
);

/**
 * Schema for the vault_instructions collection.
 *
 * Indexes:
 *   - Compound index { processedAt, issuedAt } — vault-manager uses this to
 *     fetch unprocessed instructions in issuance order.
 *   - TTL index on processedAt — processed instructions are automatically
 *     deleted after 24 h (86 400 s) to prevent unbounded collection growth.
 */
const vaultInstructionSchema = new Schema<
  VaultInstructionDocument,
  VaultInstructionModel
>(
  {
    op: {
      type: String,
      enum: [...LEGACY_VAULT_INSTRUCTION_OPS, ...VAULT_INSTRUCTION_OPS],
      required: true,
    },
    payload: { type: payloadSchema, required: true },
    issuedAt: { type: Date, required: true, default: () => new Date() },
    processedAt: { type: Date, default: null },
    abandonedAt: { type: Date, default: null },
    attempts: { type: Number, required: true, default: 0 },
    lastError: { type: String, default: null },
  },
  {
    collection: 'vault_instructions',
    // Disable automatic timestamps — issuedAt is managed explicitly so that
    // vault-manager can rely on its semantics without being conflated with
    // Mongoose's built-in createdAt.
    timestamps: false,
  },
);

vaultInstructionSchema.statics.findPendingRunIds = async function (
  this: VaultInstructionModel,
  op: 'reconcile' | 'rebuild',
  runIds?: readonly string[],
  filter?: { scopeKind?: VaultReconcileScope['kind'] },
): Promise<string[]> {
  if (runIds?.length === 0) {
    return [];
  }
  const pending = await this.find(
    {
      op,
      processedAt: null,
      abandonedAt: null,
      ...(runIds != null && { 'payload.runId': { $in: [...runIds] } }),
      ...(filter?.scopeKind != null && {
        'payload.scope.kind': filter.scopeKind,
      }),
    },
    { 'payload.runId': 1 },
  )
    .lean()
    .exec();
  return pending.flatMap((instruction) =>
    instruction.payload.runId == null ? [] : [instruction.payload.runId],
  );
};

// Compound index used by vault-manager to fetch pending instructions in order.
vaultInstructionSchema.index({ processedAt: 1, issuedAt: 1 });

// TTL index: automatically expire processed instructions after 24 hours.
vaultInstructionSchema.index({ processedAt: 1 }, { expireAfterSeconds: 86400 });

export const VaultInstruction = getOrCreateModel<
  VaultInstructionDocument,
  VaultInstructionModel
>('VaultInstruction', vaultInstructionSchema);
