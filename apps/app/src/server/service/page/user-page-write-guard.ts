import type { IUser } from '@growi/core';
import { isUserPage } from '@growi/core/dist/utils/page-path-utils';
import type { Model } from 'mongoose';
import mongoose from 'mongoose';

import { isDisabledUserPagePath } from './is-disabled-user-page-path';

export type UserPageWriteRefusal =
  | 'user-pages-disabled'
  | 'user-home-owner-missing';

type UserModelWithHomeLookup = Model<IUser> & {
  isExistUserByUserPagePath(path: string): Promise<boolean>;
};

/**
 * The user-page rules applied before a write at a path that does not hold a page yet:
 * - `newPath`: a path a page is created at or moved to; refused while user pages
 *   are disabled, and under a user home whose owner does not exist (create-page,
 *   the rename and duplicate destinations, Slack create, Change Proposal create
 *   and move). Slack create acts only on `'user-pages-disabled'`.
 * - `existingPath`: refused while user pages are disabled. No caller asks about an
 *   existing page: the viewer-filtered lookups already hide user pages while the
 *   setting is on.
 */
export const findUserPageWriteRefusal = async (paths: {
  readonly existingPath?: string;
  readonly newPath?: string;
}): Promise<UserPageWriteRefusal | null> => {
  const { existingPath, newPath } = paths;
  const touched = [existingPath, newPath].filter(
    (path): path is string => path != null,
  );
  if (touched.some(isDisabledUserPagePath)) {
    return 'user-pages-disabled';
  }
  if (newPath != null && isUserPage(newPath)) {
    const User = mongoose.model<IUser, UserModelWithHomeLookup>('User');
    if (!(await User.isExistUserByUserPagePath(newPath))) {
      return 'user-home-owner-missing';
    }
  }
  return null;
};
