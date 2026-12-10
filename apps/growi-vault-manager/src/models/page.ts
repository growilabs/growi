import type { VaultReconcileScope } from '@growi/core/dist/interfaces/vault';
import mongoose, { type Document, type Model, Schema } from 'mongoose';

import type { PageRecord } from '../services/placement/types.js';
import { afterIdFilter, scopePathFilter } from './reconcile-scope-filter.js';

// ---- Interfaces ----

type ObjectId = mongoose.Types.ObjectId;

/**
 * The fields of a GROWI page document that the placement rule needs.
 * apps/app is the write owner of the pages collection; older documents may
 * lack any of the optional fields.
 */
interface IPageLean {
  readonly _id: ObjectId;
  readonly path: string;
  readonly grant: number;
  readonly grantedUsers?: ReadonlyArray<ObjectId | null>;
  readonly grantedGroups?: ReadonlyArray<{ readonly item: ObjectId }>;
  readonly revision?: ObjectId | null;
  readonly isEmpty?: boolean | null;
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

function toPageRecord(page: IPageLean): PageRecord {
  return {
    _id: page._id.toHexString(),
    path: page.path,
    grant: page.grant,
    grantedUserIds: (page.grantedUsers ?? [])
      .filter((user): user is ObjectId => user != null)
      .map((user) => user.toHexString()),
    grantedGroupIds: (page.grantedGroups ?? []).map((group) =>
      group.item.toHexString(),
    ),
    revisionId: page.revision?.toHexString() ?? null,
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

// ---- Model export ----

/**
 * Read-only Mongoose model for GROWI's pages collection.
 * vault-manager must never call save() or any mutating operation on this model.
 */
export const PageModel = mongoose.model<IPageDocument, IPageModel>(
  'Page',
  pageSchema,
);
