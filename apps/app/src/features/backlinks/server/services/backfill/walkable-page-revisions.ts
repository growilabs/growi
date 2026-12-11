import mongoose, { Types } from 'mongoose';

import type { PageDocument, PageModel } from '~/server/models/page';

import { BACKFILL_PAGE_CONDITION } from './range';
import type { SkippedPageEntry, WalkablePageRevisions } from './skipped-pages';

const pageModel = () => mongoose.model<PageDocument, PageModel>('Page');

/**
 * The current revision of each given page the walk would scan (`BACKFILL_PAGE_CONDITION`), by
 * page id: the input of the done rule (`isSkippedEntryDone`) wherever the entries are read.
 */
export const findWalkablePageRevisions = async (
  pageIds: readonly string[],
): Promise<WalkablePageRevisions> => {
  if (pageIds.length === 0) return new Map();
  const pages = await pageModel()
    .find({ ...BACKFILL_PAGE_CONDITION, _id: { $in: pageIds } })
    .select({ _id: 1, revision: 1 })
    .lean<{ _id: Types.ObjectId; revision?: Types.ObjectId | null }[]>();
  return new Map(
    pages.map((page) => [
      page._id.toString(),
      page.revision?.toString() ?? null,
    ]),
  );
};

/**
 * Whether any entry is not done, by the done rule, in one query that stops at its first match:
 * an entry is not done exactly when its page is walkable and still at the entry's revision.
 * Each id is matched with its own entry's revision, never with another entry's.
 */
export const hasSkippedEntryNotDone = async (
  entries: readonly Pick<SkippedPageEntry, 'pageId' | 'revisionId'>[],
): Promise<boolean> => {
  if (entries.length === 0) return false;
  const page = await pageModel()
    .findOne({
      ...BACKFILL_PAGE_CONDITION,
      $or: entries.map((entry) => ({
        _id: new Types.ObjectId(entry.pageId),
        // null also matches a page with no `revision` field, as the done rule reads it.
        revision:
          entry.revisionId != null
            ? new Types.ObjectId(entry.revisionId)
            : null,
      })),
    })
    .select({ _id: 1 })
    .lean();
  return page != null;
};
