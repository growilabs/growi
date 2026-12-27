import ExternalUserGroupRelation from '~/features/external-user-group/server/models/external-user-group-relation';
import UserGroupRelation from '~/server/models/user-group-relation';

/**
 * Resolve all group IDs (internal + external) that a given user belongs to.
 *
 * Both UserGroupRelation and ExternalUserGroupRelation expose the same static
 * findAllUserGroupIdsRelatedToUser(user) API where `user` must be an object
 * with an `_id` property.
 */
export const resolveGroupIds = async (userId: string): Promise<string[]> => {
  const userLike = { _id: userId };

  const [internalIds, externalIds] = await Promise.all([
    UserGroupRelation.findAllUserGroupIdsRelatedToUser(userLike),
    ExternalUserGroupRelation.findAllUserGroupIdsRelatedToUser(userLike),
  ]);

  // Deduplicate and convert ObjectIdLike values to plain strings
  const combined = new Set([
    ...internalIds.map((id) => id.toString()),
    ...externalIds.map((id) => id.toString()),
  ]);

  return [...combined];
};
