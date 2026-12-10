import {
  LEGACY_VAULT_INSTRUCTION_OPS,
  type LegacyVaultInstructionOp,
  VAULT_INSTRUCTION_OPS,
  VAULT_PLACEMENT_BATCH_SIZE,
  type VaultInstruction,
  type VaultInstructionDoc,
  type VaultInstructionOp,
  type VaultInstructionPayload,
  type VaultReconcileScope,
} from '@growi/core/dist/interfaces/vault';
import mongoose, { type Document, type Model, Schema } from 'mongoose';

// Use ResumeToken and ChangeStream types re-exported through mongoose.mongo (mongodb v4)
type ResumeToken = InstanceType<typeof mongoose.mongo.Binary> | object;
type ChangeStream = InstanceType<typeof mongoose.mongo.ChangeStream>;
type OperationTime = InstanceType<typeof mongoose.mongo.Timestamp>;
type WatchStartOptions = {
  readonly resumeAfter?: ResumeToken;
  readonly startAtOperationTime?: OperationTime;
};

/**
 * Where a change stream opened by `watchInserts` starts. Omit it to start
 * from the moment the stream is opened.
 */
export type WatchInsertsStart =
  | { readonly resumeToken: ResumeToken; readonly startAtOperationTime?: never }
  | {
      readonly startAtOperationTime: OperationTime;
      readonly resumeToken?: never;
    };

// ---- Mongoose document interface ----

/** A legacy instruction, applied by VaultNamespaceBuilder until task 6.3 removes it. */
export type LegacyStoredInstruction = Pick<
  VaultInstructionDoc,
  'op' | 'payload'
>;

/** An instruction as the processor routes it: the op decides the payload's shape. */
export type StoredInstruction = LegacyStoredInstruction | VaultInstruction;

const PLACEMENT_OPS: ReadonlySet<string> = new Set(VAULT_INSTRUCTION_OPS);

/** True for the ops of the placement contract, false for the legacy ones. */
export function isPlacementInstruction(
  instruction: StoredInstruction,
): instruction is VaultInstruction {
  return PLACEMENT_OPS.has(instruction.op);
}

/**
 * A stored instruction document with Mongoose Document methods. The op and
 * payload are kept flat here, as one document holds every payload shape; read
 * them through `toStoredInstruction`, which checks the payload against the op.
 * vault-manager owns only processedAt / abandonedAt / attempts / lastError writes.
 * apps/app is the write owner for all other fields.
 */
export interface IVaultInstructionDocument
  // Omit _id from VaultInstructionDoc so Mongoose Document's _id takes precedence
  extends Omit<VaultInstructionDoc, '_id' | 'op' | 'payload'>,
    Document {
  readonly op: LegacyVaultInstructionOp | VaultInstructionOp;
  readonly payload: StoredPayload;
  /** Mark this instruction as successfully processed. */
  markProcessed(): Promise<void>;
  /** Mark this instruction as abandoned in a single update. */
  markAbandoned(attempts: number, lastError: string): Promise<void>;
}

// ---- Bulk-upsert entry sub-schema ----

const bulkUpsertEntrySchema = new Schema(
  {
    pageId: { type: String, required: true },
    pagePath: { type: String, required: true },
    revisionId: { type: String, required: true },
  },
  { _id: false },
);

// ---- Payload sub-schema ----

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
export type StoredPayload = VaultInstructionPayload &
  Partial<
    Pick<
      Extract<VaultInstruction, { op: 'place-pages' }>['payload'] &
        Extract<VaultInstruction, { op: 'reconcile' }>['payload'],
      'pageIds' | 'runId' | 'scope' | 'maxPages'
    >
  >;

const payloadSchema = new Schema<StoredPayload>(
  {
    // legacy ops
    namespace: { type: String },
    pageId: { type: String },
    pagePath: { type: String },
    revisionId: { type: String },
    entries: { type: [bulkUpsertEntrySchema] },
    oldPrefix: { type: String },
    newPrefix: { type: String },
    // placement ops; no defaults, so a payload carries only what was written
    pageIds: { type: [String], default: undefined },
    runId: { type: String },
    scope: { type: reconcileScopeSchema, default: undefined },
    maxPages: { type: Number },
  },
  { _id: false },
);

// ---- Reading the payload of a placement op ----

function isGrowiPagePath(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('/');
}

function toScope(
  scope: StoredPayload['scope'],
): VaultReconcileScope | undefined {
  switch (scope?.kind) {
    case 'all':
      return { kind: 'all' };
    case 'subtree':
    case 'page':
      return isGrowiPagePath(scope.pagePath)
        ? { kind: scope.kind, pagePath: scope.pagePath }
        : undefined;
    default:
      return undefined;
  }
}

/**
 * Narrows a stored document to the instruction its op names, as plain values
 * (no Mongoose arrays or subdocuments). Returns undefined for a placement op
 * whose payload lacks what the op needs: such an instruction can never be
 * applied. A legacy payload is passed through as before.
 */
export function toStoredInstruction(
  op: LegacyVaultInstructionOp | VaultInstructionOp,
  payload: StoredPayload,
): StoredInstruction | undefined {
  switch (op) {
    case 'place-pages': {
      const pageIds = payload.pageIds;
      if (
        pageIds == null ||
        pageIds.length > VAULT_PLACEMENT_BATCH_SIZE ||
        !pageIds.every((id) => typeof id === 'string')
      ) {
        return undefined;
      }
      return { op, payload: { pageIds: [...pageIds] } };
    }
    case 'reconcile': {
      const scope = toScope(payload.scope);
      const maxPages = payload.maxPages ?? null;
      if (
        typeof payload.runId !== 'string' ||
        scope == null ||
        (maxPages != null && !Number.isInteger(maxPages))
      ) {
        return undefined;
      }
      return { op, payload: { runId: payload.runId, scope, maxPages } };
    }
    case 'rebuild':
      return typeof payload.runId === 'string'
        ? { op, payload: { runId: payload.runId } }
        : undefined;
    default:
      return { op, payload };
  }
}

// ---- Model interface ----

export interface IVaultInstructionModel
  extends Model<IVaultInstructionDocument> {
  /**
   * Returns a Mongoose Query for all unprocessed, non-abandoned instructions
   * ordered by issuedAt, then _id.
   * Used by VaultInstructionWatcher during the startup drain phase.
   */
  drainCursor(): ReturnType<IVaultInstructionModel['find']>;

  /**
   * Abandons every unprocessed, non-abandoned instruction that has already been
   * attempted (attempts >= 1). Returns the number of instructions abandoned.
   */
  abandonLegacyFailures(): Promise<number>;

  /** Returns the number of abandoned instructions currently stored. */
  countAbandoned(): Promise<number>;

  /**
   * Opens a MongoDB change stream restricted to insert operations on the
   * vault_instructions collection, starting after a resume token from
   * vault_sync_state or at a server operation time (inclusive).
   */
  watchInserts(start?: WatchInsertsStart): ChangeStream;

  /**
   * Returns the server's majority-committed operation time, usable as
   * `startAtOperationTime`. Requires a replica set.
   */
  currentOperationTime(): Promise<OperationTime>;

  /**
   * Marks every still-unprocessed, non-abandoned instruction issued before
   * `issuedAt` as processed, so a startup drain never replays it.
   */
  supersedeUnprocessedBefore(issuedAt: Date): Promise<void>;

  /**
   * The still-unprocessed, non-abandoned instructions of the given ops issued
   * before `issuedAt`: those supersedeUnprocessedBefore would mark processed.
   */
  findUnprocessedBefore(
    issuedAt: Date,
    ops: readonly VaultInstructionOp[],
  ): Promise<IVaultInstructionDocument[]>;
}

// ---- Main schema ----

const vaultInstructionSchema = new Schema<
  IVaultInstructionDocument,
  IVaultInstructionModel
>(
  {
    op: {
      type: String,
      required: true,
      enum: [...LEGACY_VAULT_INSTRUCTION_OPS, ...VAULT_INSTRUCTION_OPS],
    },
    payload: { type: payloadSchema, required: true },
    issuedAt: { type: Date, required: true },
    processedAt: { type: Date, default: null },
    abandonedAt: { type: Date, default: null },
    attempts: { type: Number, default: 0 },
    lastError: { type: String, default: null },
  },
  {
    collection: 'vault_instructions',
    timestamps: false,
    // Disable version key; apps/app controls schema evolution
    versionKey: false,
  },
);

// ---- Indexes ----

/**
 * TTL index: processed documents expire 24 hours after processedAt.
 * Only fires when processedAt is non-null; null values are excluded from TTL eviction.
 */
vaultInstructionSchema.index(
  { processedAt: 1 },
  { expireAfterSeconds: 86400, sparse: true },
);

/**
 * TTL index: abandoned documents expire 30 days after abandonedAt.
 * Documents whose abandonedAt is null or absent are not eligible for eviction.
 */
vaultInstructionSchema.index(
  { abandonedAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 30 },
);

/**
 * Compound index for drain query: find unprocessed instructions ordered by issuedAt.
 * Pattern: find({ processedAt: null, abandonedAt: null }).sort({ issuedAt: 1, _id: 1 })
 */
vaultInstructionSchema.index({ processedAt: 1, issuedAt: 1 });

// ---- Instance methods ----

/**
 * Marks this instruction as successfully processed by setting processedAt to now.
 * vault-manager calls this after VaultNamespaceBuilder.applyInstruction succeeds.
 */
vaultInstructionSchema.methods.markProcessed = async function (
  this: IVaultInstructionDocument,
): Promise<void> {
  await VaultInstructionModel.updateOne(
    { _id: this._id },
    { $set: { processedAt: new Date() } },
  );
};

/**
 * Marks this instruction as abandoned: it is never retried and is kept for
 * inspection until the abandonedAt TTL expires it.
 */
vaultInstructionSchema.methods.markAbandoned = async function (
  this: IVaultInstructionDocument,
  attempts: number,
  lastError: string,
): Promise<void> {
  await VaultInstructionModel.updateOne(
    { _id: this._id },
    { $set: { abandonedAt: new Date(), attempts, lastError } },
  );
};

// ---- Static implementations ----

vaultInstructionSchema.statics.drainCursor = function (
  this: IVaultInstructionModel,
) {
  return this.find({ processedAt: null, abandonedAt: null }).sort({
    issuedAt: 1,
    _id: 1,
  });
};

vaultInstructionSchema.statics.abandonLegacyFailures = async function (
  this: IVaultInstructionModel,
): Promise<number> {
  const result = await this.updateMany(
    { processedAt: null, abandonedAt: null, attempts: { $gte: 1 } },
    { $set: { abandonedAt: new Date() } },
  );
  return result.modifiedCount;
};

vaultInstructionSchema.statics.countAbandoned = function (
  this: IVaultInstructionModel,
): Promise<number> {
  return this.countDocuments({ abandonedAt: { $ne: null } }).exec();
};

vaultInstructionSchema.statics.watchInserts = function (
  this: IVaultInstructionModel,
  start?: WatchInsertsStart,
): ChangeStream {
  const pipeline = [{ $match: { operationType: 'insert' } }];
  // Access the underlying MongoDB native collection to open the change stream
  return this.collection.watch(
    pipeline,
    toChangeStreamOptions(start),
  ) as unknown as ChangeStream;
};

function toChangeStreamOptions(start?: WatchInsertsStart): WatchStartOptions {
  if (start?.resumeToken != null) {
    return { resumeAfter: start.resumeToken };
  }
  if (start?.startAtOperationTime != null) {
    return { startAtOperationTime: start.startAtOperationTime };
  }
  return {};
}

// A majority read reports the majority commit point, so every write before it
// is visible to the drain (research.md, "T の取り方").
vaultInstructionSchema.statics.currentOperationTime = async function (
  this: IVaultInstructionModel,
): Promise<OperationTime> {
  const reply = await this.db.db.command({
    find: this.collection.collectionName,
    filter: { _id: { $in: [] } },
    limit: 1,
    singleBatch: true,
    readConcern: { level: 'majority' },
  });
  const { operationTime } = reply;
  if (!(operationTime instanceof mongoose.mongo.Timestamp)) {
    throw new Error(
      'The MongoDB server did not report an operation time; a replica set is required',
    );
  }
  return operationTime;
};

vaultInstructionSchema.statics.supersedeUnprocessedBefore = async function (
  this: IVaultInstructionModel,
  issuedAt: Date,
): Promise<void> {
  await this.updateMany(
    { processedAt: null, abandonedAt: null, issuedAt: { $lt: issuedAt } },
    { $set: { processedAt: new Date() } },
  );
};

vaultInstructionSchema.statics.findUnprocessedBefore = function (
  this: IVaultInstructionModel,
  issuedAt: Date,
  ops: readonly VaultInstructionOp[],
): Promise<IVaultInstructionDocument[]> {
  return this.find({
    op: { $in: ops },
    processedAt: null,
    abandonedAt: null,
    issuedAt: { $lt: issuedAt },
  }).exec();
};

// ---- Model export ----

/**
 * Mongoose model for the vault_instructions collection.
 * vault-manager has read access and limited write access
 * (processedAt / abandonedAt / attempts / lastError only).
 */
export const VaultInstructionModel = mongoose.model<
  IVaultInstructionDocument,
  IVaultInstructionModel
>('VaultInstruction', vaultInstructionSchema);

// Re-export the ResumeToken type alias for callers (e.g., VaultInstructionWatcher)
export type { ChangeStream as VaultChangeStream, OperationTime, ResumeToken };
