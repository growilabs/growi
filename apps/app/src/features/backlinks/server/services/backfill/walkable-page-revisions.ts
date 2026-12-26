import mongoose, { type Types } from 'mongoose';

import type { PageDocument, PageModel } from '~/server/models/page';

import { BACKFILL_PAGE_CONDITION } from './range';
import type { WalkablePageRevisions } from './skipped-pages';

/**
 * The current revision of each given page the walk would scan (`BACKFILL_PAGE_CONDITION`), by
 * page id: the input of the done rule (`isSkippedEntryDone`) wherever the entries are read.
 */
export const findWalkablePageRevisions = async (
  pageIds: readonly string[],
): Promise<WalkablePageRevisions> => {
  if (pageIds.length === 0) return new Map();
  const pages = await mongoose
    .model<PageDocument, PageModel>('Page')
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
