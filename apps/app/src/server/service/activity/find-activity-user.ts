import type { IUserHasId } from '@growi/core';
import mongoose from 'mongoose';

import type { ActivityUser } from '~/server/models/activity';
import { UserStatus } from '~/server/models/user/conts';

/**
 * The user to record for work that kept only a user id. The name is null when
 * the user has been deleted, because deleting overwrites it with a placeholder.
 */
export const findActivityUser = async (
  userId: string,
): Promise<ActivityUser> => {
  const user = await mongoose
    .model<IUserHasId>('User')
    .findOne(
      { _id: userId, status: { $ne: UserStatus.STATUS_DELETED } },
      'username',
    );
  return { _id: userId, username: user?.username ?? null };
};
