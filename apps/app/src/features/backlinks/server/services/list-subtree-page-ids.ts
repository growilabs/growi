import mongoose, { type Types } from 'mongoose';

import type { PageDocument, PageModel } from '~/server/models/page';
import { PageQueryBuilder } from '~/server/models/page';

/**
 * Calls `onPageId` with the id of every non-deleted, non-empty page at `path` and under it,
 * streamed from a cursor so only ids are read, never the page documents.
 *
 * `/` lists every page in the wiki: the descendants condition adds no filter for the top page.
 */
export const forEachSubtreePageId = async (
  path: string,
  onPageId: (pageId: string) => void,
): Promise<void> => {
  const Page = mongoose.model<PageDocument, PageModel>('Page');

  // Both filters match the legacy shapes: a null status means published, and the builder's
  // default empty-page filter matches a page with no `isEmpty` field.
  const builder = new PageQueryBuilder(Page.find())
    .addConditionToExcludeTrashed()
    .addConditionToListWithDescendants(path);

  const cursor: AsyncIterable<{ _id: Types.ObjectId }> = builder.query
    .select('_id')
    .lean()
    .cursor();
  for await (const page of cursor) {
    onPageId(page._id.toString());
  }
};
