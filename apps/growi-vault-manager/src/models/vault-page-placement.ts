import type { VaultReconcileScope } from '@growi/core/dist/interfaces/vault';
import { escapeStringForMongoRegex } from '@growi/core/dist/utils';
import mongoose, { type Model, Schema } from 'mongoose';

import type {
  PlacementRecord,
  PlacementTarget,
} from '../services/placement/types.js';
import { afterIdFilter, scopePathFilter } from './reconcile-scope-filter.js';

// ---- Interfaces ----

/** One document per page; `_id` is the page id. */
interface IVaultPagePlacement {
  readonly _id: string;
  readonly pagePath: string;
  readonly revisionId: string | null;
  readonly blobOid: string | null;
  readonly targets: readonly PlacementTarget[];
  readonly updatedAt: Date;
}

/** Targets to add to a page's record before its files are written. */
export interface PlacementWidening {
  /** Recorded only when the page has no record yet. */
  readonly pagePath: string;
  readonly targets: readonly PlacementTarget[];
}

/** A page's record after its files are written; no targets deletes the record. */
export type PlacementNarrowing = Omit<PlacementRecord, 'pageId'>;

export interface IVaultPagePlacementModel extends Model<IVaultPagePlacement> {
  findByPageIds(
    pageIds: readonly string[],
  ): Promise<ReadonlyMap<string, PlacementRecord>>;

  /** Reads every page recorded at any of `targets`. */
  findClaimants(
    targets: readonly PlacementTarget[],
  ): Promise<PlacementRecord[]>;

  /**
   * Reads every page recorded at a file under any of `folders`, at any depth,
   * taking each target's file path as a folder in its namespace.
   */
  findUnderFolders(
    folders: readonly PlacementTarget[],
  ): Promise<PlacementRecord[]>;

  /** Reads up to `limit` records in `scope` (by the path when last placed) after `afterId`, in page id order. */
  findAfter(
    scope: VaultReconcileScope,
    afterId: string | null,
    limit: number,
  ): Promise<PlacementRecord[]>;

  /**
   * Adds targets to each page's record, keeping the ones it has, and forgets
   * each existing record's blob. A page with nothing to add gets no new record.
   */
  widen(entries: ReadonlyMap<string, PlacementWidening>): Promise<void>;

  /** Replaces each page's record, deleting the ones left with no targets. */
  narrow(entries: ReadonlyMap<string, PlacementNarrowing>): Promise<void>;

  deleteAll(): Promise<void>;
}

// The driver's AnyBulkWriteOperation, reached through mongoose (mongodb is not a direct dependency).
type BulkWriteOperation = Parameters<
  typeof VaultPagePlacementModel.bulkWrite<IVaultPagePlacement>
>[0][number];

// ---- Schema ----

const targetSchema = new Schema<PlacementTarget>(
  {
    namespace: { type: String, required: true },
    filePath: { type: String, required: true },
  },
  { _id: false },
);

const vaultPagePlacementSchema = new Schema<
  IVaultPagePlacement,
  IVaultPagePlacementModel
>(
  {
    _id: { type: String },
    pagePath: { type: String, required: true },
    revisionId: { type: String, default: null },
    blobOid: { type: String, default: null },
    targets: { type: [targetSchema], default: [] },
    updatedAt: { type: Date, required: true },
  },
  {
    collection: 'vault_page_placements',
    versionKey: false,
    timestamps: false,
  },
);

// ---- Indexes ----

/** Finds the pages claiming a target. */
vaultPagePlacementSchema.index({
  'targets.namespace': 1,
  'targets.filePath': 1,
});

/** Reads a subtree by the path when last placed. */
vaultPagePlacementSchema.index({ pagePath: 1 });

// ---- Static implementations ----

function toRecord(doc: IVaultPagePlacement): PlacementRecord {
  return {
    pageId: doc._id,
    pagePath: doc.pagePath,
    revisionId: doc.revisionId ?? null,
    blobOid: doc.blobOid ?? null,
    targets: doc.targets.map(toTarget),
  };
}

// Built in one field order everywhere: $addToSet compares subdocuments field by field, in order.
function toTarget(target: PlacementTarget): PlacementTarget {
  return { namespace: target.namespace, filePath: target.filePath };
}

vaultPagePlacementSchema.statics.findByPageIds = async function (
  this: IVaultPagePlacementModel,
  pageIds: readonly string[],
): Promise<ReadonlyMap<string, PlacementRecord>> {
  if (pageIds.length === 0) {
    return new Map();
  }
  const docs = await this.find({ _id: { $in: pageIds } })
    .lean<IVaultPagePlacement[]>()
    .exec();
  return new Map(docs.map((doc) => [doc._id, toRecord(doc)]));
};

vaultPagePlacementSchema.statics.findClaimants = async function (
  this: IVaultPagePlacementModel,
  targets: readonly PlacementTarget[],
): Promise<PlacementRecord[]> {
  const filePathsByNamespace = new Map<string, Set<string>>();
  for (const { namespace, filePath } of targets) {
    const filePaths = filePathsByNamespace.get(namespace) ?? new Set<string>();
    filePaths.add(filePath);
    filePathsByNamespace.set(namespace, filePaths);
  }
  if (filePathsByNamespace.size === 0) {
    return [];
  }
  const docs = await this.find({
    $or: [...filePathsByNamespace].map(([namespace, filePaths]) => ({
      targets: { $elemMatch: { namespace, filePath: { $in: [...filePaths] } } },
    })),
  })
    .lean<IVaultPagePlacement[]>()
    .exec();
  return docs.map(toRecord);
};

vaultPagePlacementSchema.statics.findUnderFolders = async function (
  this: IVaultPagePlacementModel,
  folders: readonly PlacementTarget[],
): Promise<PlacementRecord[]> {
  const unique = new Map(
    folders.map((folder) => [
      `${folder.namespace}\0${folder.filePath}`,
      folder,
    ]),
  );
  if (unique.size === 0) {
    return [];
  }
  const docs = await this.find({
    $or: [...unique.values()].map(({ namespace, filePath }) => ({
      targets: {
        $elemMatch: {
          namespace,
          filePath: {
            $regex: new RegExp(`^${escapeStringForMongoRegex(filePath)}/`),
          },
        },
      },
    })),
  })
    .lean<IVaultPagePlacement[]>()
    .exec();
  return docs.map(toRecord);
};

vaultPagePlacementSchema.statics.findAfter = async function (
  this: IVaultPagePlacementModel,
  scope: VaultReconcileScope,
  afterId: string | null,
  limit: number,
): Promise<PlacementRecord[]> {
  // Page ids are lowercase 24-digit hex, so string order is ObjectId order.
  const docs = await this.find({
    ...afterIdFilter(afterId),
    ...scopePathFilter('pagePath', scope),
  })
    .sort({ _id: 1 })
    .limit(limit)
    .lean<IVaultPagePlacement[]>()
    .exec();
  return docs.map(toRecord);
};

vaultPagePlacementSchema.statics.widen = async function (
  this: IVaultPagePlacementModel,
  entries: ReadonlyMap<string, PlacementWidening>,
): Promise<void> {
  const updatedAt = new Date();
  const operations: BulkWriteOperation[] = [];
  for (const [pageId, { pagePath, targets }] of entries) {
    // A non-null blob promises the last placement was narrowed (research.md P19),
    // so it is forgotten even when nothing is added.
    operations.push(
      targets.length === 0
        ? {
            updateOne: {
              filter: { _id: pageId },
              update: { $set: { blobOid: null, updatedAt } },
            },
          }
        : {
            updateOne: {
              filter: { _id: pageId },
              update: {
                $addToSet: { targets: { $each: targets.map(toTarget) } },
                $set: { blobOid: null, updatedAt },
                // The path stays the one last placed, so a reconcile of the old
                // subtree still finds a page whose placement stopped half way.
                $setOnInsert: { pagePath, revisionId: null },
              },
              upsert: true,
            },
          },
    );
  }
  if (operations.length > 0) {
    await this.bulkWrite(operations, { ordered: false });
  }
};

vaultPagePlacementSchema.statics.narrow = async function (
  this: IVaultPagePlacementModel,
  entries: ReadonlyMap<string, PlacementNarrowing>,
): Promise<void> {
  const updatedAt = new Date();
  const operations: BulkWriteOperation[] = [];
  for (const [pageId, { pagePath, revisionId, blobOid, targets }] of entries) {
    operations.push(
      targets.length === 0
        ? { deleteOne: { filter: { _id: pageId } } }
        : {
            updateOne: {
              filter: { _id: pageId },
              update: {
                $set: {
                  pagePath,
                  revisionId,
                  blobOid,
                  targets: targets.map(toTarget),
                  updatedAt,
                },
              },
              upsert: true,
            },
          },
    );
  }
  if (operations.length > 0) {
    await this.bulkWrite(operations, { ordered: false });
  }
};

vaultPagePlacementSchema.statics.deleteAll = async function (
  this: IVaultPagePlacementModel,
): Promise<void> {
  await this.deleteMany({});
};

// ---- Model export ----

/**
 * Mongoose model for the vault_page_placements collection: where each page's
 * file is placed. Only vault-manager reads and writes it.
 */
export const VaultPagePlacementModel = mongoose.model<
  IVaultPagePlacement,
  IVaultPagePlacementModel
>('VaultPagePlacement', vaultPagePlacementSchema);
