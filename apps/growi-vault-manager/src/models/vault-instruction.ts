import type {
  VaultInstructionDoc,
  VaultInstructionOp,
  VaultInstructionPayload,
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

/**
 * Extends VaultInstructionDoc with Mongoose Document methods.
 * vault-manager owns only processedAt / abandonedAt / attempts / lastError writes.
 * apps/app is the write owner for all other fields.
 */
export interface IVaultInstructionDocument
  // Omit _id from VaultInstructionDoc so Mongoose Document's _id takes precedence
  extends Omit<VaultInstructionDoc, '_id'>,
    Document {
  /** Mark this instruction as successfully processed. */
  markProcessed(): Promise<void>;
  /** Mark this instruction as abandoned in a single update. */
  markAbandoned(attempts: number, lastError: string): Promise<void>;
  /** Record a processing failure: increment attempts and store the error message. */
  recordFailure(errorMessage: string): Promise<void>;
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

const payloadSchema = new Schema<VaultInstructionPayload>(
  {
    namespace: { type: String },
    pageId: { type: String },
    pagePath: { type: String },
    revisionId: { type: String },
    entries: { type: [bulkUpsertEntrySchema] },
    oldPrefix: { type: String },
    newPrefix: { type: String },
  },
  { _id: false },
);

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
   * Updates processedAt for the given document _id.
   * Preferred when the caller does not hold the document instance.
   */
  setProcessedAt(id: string, at?: Date): Promise<void>;

  /**
   * Increments attempts and records lastError for the given document _id.
   */
  appendFailure(id: string, errorMessage: string): Promise<void>;

  /**
   * Marks every still-unprocessed, non-abandoned instruction issued before
   * `issuedAt` as processed, so a startup drain never replays it.
   */
  supersedeUnprocessedBefore(issuedAt: Date): Promise<void>;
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
      enum: [
        'upsert',
        'bulk-upsert',
        'remove',
        'rename-prefix',
        'reset-all',
      ] satisfies VaultInstructionOp[],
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

/**
 * Records a processing failure: increments the attempts counter and stores
 * the error message. processedAt remains null so the instruction can be retried.
 */
vaultInstructionSchema.methods.recordFailure = async function (
  this: IVaultInstructionDocument,
  errorMessage: string,
): Promise<void> {
  await VaultInstructionModel.updateOne(
    { _id: this._id },
    {
      $inc: { attempts: 1 },
      $set: { lastError: errorMessage },
    },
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

vaultInstructionSchema.statics.setProcessedAt = async function (
  this: IVaultInstructionModel,
  id: string,
  at: Date = new Date(),
): Promise<void> {
  await this.updateOne({ _id: id }, { $set: { processedAt: at } });
};

vaultInstructionSchema.statics.appendFailure = async function (
  this: IVaultInstructionModel,
  id: string,
  errorMessage: string,
): Promise<void> {
  await this.updateOne(
    { _id: id },
    { $inc: { attempts: 1 }, $set: { lastError: errorMessage } },
  );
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
