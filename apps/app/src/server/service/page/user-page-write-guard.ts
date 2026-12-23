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
 * The user-page rules for a path a page is about to be created at or moved to:
 * refused while user pages are disabled, and under a user home whose owner does
 * not exist. Slack create acts only on `'user-pages-disabled'`. An existing page
 * needs no such check: the viewer-filtered lookups hide it.
 */
export const findUserPageWriteRefusal = async (
  newPath: string,
): Promise<UserPageWriteRefusal | null> => {
  if (isDisabledUserPagePath(newPath)) {
    return 'user-pages-disabled';
  }
  if (isUserPage(newPath)) {
    const User = mongoose.model<IUser, UserModelWithHomeLookup>('User');
    if (!(await User.isExistUserByUserPagePath(newPath))) {
      return 'user-home-owner-missing';
    }
  }
  return null;
};
