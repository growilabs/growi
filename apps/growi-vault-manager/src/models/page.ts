import type { VaultReconcileScope } from '@growi/core/dist/interfaces/vault';
import mongoose, { type Document, type Model, Schema } from 'mongoose';

import type { PageRecord } from '../services/placement/types.js';
import { afterIdFilter, scopePathFilter } from './reconcile-scope-filter.js';

// ---- Interfaces ----

type ObjectId = mongoose.Types.ObjectId;

/**
 * The fields of a GROWI page document that the placement rule needs.
 * apps/app is the write owner of the pages collection; older documents may
 * lack any of the optional fields. Lean reads do not cast, so an id value may be
 * anything the document holds; toPageRecord keeps only the valid ones.
 */
interface IPageLean {
  readonly _id: ObjectId;
  readonly path: string;
  readonly grant: number;
  readonly grantedUsers?: ReadonlyArray<unknown>;
  readonly grantedGroups?: ReadonlyArray<{ readonly item?: unknown } | null>;
  readonly revision?: unknown;
  readonly isEmpty?: boolean | null;
  readonly parent?: ObjectId | null;
}

export interface IPageDocument extends Omit<IPageLean, '_id'>, Document {}

export interface IPageModel extends Model<IPageDocument> {
  /** Reads the pages with the given ids; malformed and unknown ids are skipped. */
  findRecordsByIds(ids: readonly string[]): Promise<PageRecord[]>;

  /** Reads up to `limit` pages in `scope` whose id is greater than `afterId`, in id order. */
  findRecordsAfter(
    scope: VaultReconcileScope,
    afterId: string | null,
    limit: number,
  ): Promise<PageRecord[]>;

  /**
   * Counts the non-empty pages of the page tree (`parent` set) in `scope`, as apps/app's
   * descendantCount does, stopping at `limit`. A root out of the tree is not counted, where
   * apps/app adds it as 1, so the count is never above apps/app's.
   */
  countNonEmptyInScope(
    scope: VaultReconcileScope,
    limit: number,
  ): Promise<number>;
}

// ---- Schema ----

/**
 * Read-only schema covering only the fields that vault-manager accesses.
 * strict: true rejects undeclared fields to enforce the principle of least privilege.
 */
const pageSchema = new Schema<IPageDocument, IPageModel>(
  {
    path: { type: String },
    grant: { type: Number },
    grantedUsers: { type: [Schema.Types.ObjectId], default: undefined },
    grantedGroups: {
      type: [new Schema({ item: Schema.Types.ObjectId }, { _id: false })],
      default: undefined,
    },
    revision: { type: Schema.Types.ObjectId },
    isEmpty: { type: Boolean },
    // Read only to count pages in the page tree; with strict schemas mongoose drops a
    // query condition on an undeclared path.
    parent: { type: Schema.Types.ObjectId },
  },
  {
    collection: 'pages',
    versionKey: false,
    timestamps: false,
    strict: true,
    // vault-manager never writes pages: no collection or index creation either
    autoCreate: false,
    autoIndex: false,
  },
);

// ---- Static implementations ----

const RECORD_PROJECTION = {
  path: 1,
  grant: 1,
  grantedUsers: 1,
  'grantedGroups.item': 1,
  revision: 1,
  isEmpty: 1,
} as const;

// Placement must follow the latest write; a lagging secondary could place a
// page by a grant or revision it no longer has.
const READ_PREFERENCE = 'primary';

// Only ids stored as ObjectIds are kept, as apps/app's grant queries match only those;
// a page with any other value there gets fewer or no placements instead of failing the
// whole read batch.
function toValidIdString(value: unknown): string | null {
  return value instanceof mongoose.Types.ObjectId ? value.toHexString() : null;
}

function toValidIdStrings(values: ReadonlyArray<unknown>): string[] {
  return values.flatMap((value) => {
    const id = toValidIdString(value);
    return id == null ? [] : [id];
  });
}

function toPageRecord(page: IPageLean): PageRecord {
  return {
    _id: page._id.toHexString(),
    path: page.path,
    grant: page.grant,
    grantedUserIds: toValidIdStrings(page.grantedUsers ?? []),
    grantedGroupIds: toValidIdStrings(
      (page.grantedGroups ?? []).map((group) => group?.item),
    ),
    revisionId: toValidIdString(page.revision),
    // v4 pages may carry isEmpty: null
    isEmpty: page.isEmpty === true,
  };
}

pageSchema.statics.findRecordsByIds = async function (
  this: IPageModel,
  ids: readonly string[],
): Promise<PageRecord[]> {
  const validIds = ids.filter((id) => mongoose.Types.ObjectId.isValid(id));
  if (validIds.length === 0) {
    return [];
  }
  const pages = await this.find({ _id: { $in: validIds } }, RECORD_PROJECTION)
    .read(READ_PREFERENCE)
    .lean<IPageLean[]>()
    .exec();
  return pages.map(toPageRecord);
};

pageSchema.statics.findRecordsAfter = async function (
  this: IPageModel,
  scope: VaultReconcileScope,
  afterId: string | null,
  limit: number,
): Promise<PageRecord[]> {
  const pages = await this.find(
    { ...afterIdFilter(afterId), ...scopePathFilter('path', scope) },
    RECORD_PROJECTION,
  )
    .sort({ _id: 1 })
    .limit(limit)
    .read(READ_PREFERENCE)
    .lean<IPageLean[]>()
    .exec();
  return pages.map(toPageRecord);
};

pageSchema.statics.countNonEmptyInScope = function (
  this: IPageModel,
  scope: VaultReconcileScope,
  limit: number,
): Promise<number> {
  return this.countDocuments(
    {
      ...scopePathFilter('path', scope),
      isEmpty: { $ne: true },
      parent: { $ne: null },
    },
    { limit },
  )
    .read(READ_PREFERENCE)
    .exec();
};

// ---- Model export ----

/**
 * Read-only Mongoose model for GROWI's pages collection.
 * vault-manager must never call save() or any mutating operation on this model.
 */
export const PageModel = mongoose.model<IPageDocument, IPageModel>(
  'Page',
  pageSchema,
);
