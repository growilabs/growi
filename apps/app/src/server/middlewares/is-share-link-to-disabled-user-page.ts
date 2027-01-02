import mongoose from 'mongoose';

import type { PageDocument, PageModel } from '~/server/models/page';
import {
  areUserPagesDisabled,
  isDisabledUserPagePath,
} from '~/server/service/page/is-disabled-user-page-path';

/**
 * Whether a share link points to a user page hidden by
 * `security:disableUserPages`. Such a link must not certify a request.
 */
export const isShareLinkToDisabledUserPage = async (
  relatedPageId: string,
): Promise<boolean> => {
  // Spare the page lookup while the setting is off.
  if (!areUserPagesDisabled()) {
    return false;
  }

  const Page = mongoose.model<PageDocument, PageModel>('Page');
  const page = await Page.findOne(
    { _id: { $eq: relatedPageId } },
    { path: 1 },
  ).lean();

  return page != null && isDisabledUserPagePath(page.path);
};
