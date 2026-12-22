import { Types } from 'mongoose';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ExternalUserGroupRelation from '~/features/external-user-group/server/models/external-user-group-relation';
import UserGroupRelation from '~/server/models/user-group-relation';

import { resolveGroupIds } from './reader-identity';

vi.mock('~/server/models/user-group-relation', () => ({
  default: { findAllUserGroupIdsRelatedToUser: vi.fn() },
}));

vi.mock(
  '~/features/external-user-group/server/models/external-user-group-relation',
  () => ({
    default: { findAllUserGroupIdsRelatedToUser: vi.fn() },
  }),
);

const id1 = new Types.ObjectId();
const id2 = new Types.ObjectId();

describe('resolveGroupIds', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(
      UserGroupRelation.findAllUserGroupIdsRelatedToUser,
    ).mockResolvedValue([]);
    vi.mocked(
      ExternalUserGroupRelation.findAllUserGroupIdsRelatedToUser,
    ).mockResolvedValue([]);
  });

  it('returns an empty list for a user with no group memberships', async () => {
    expect(await resolveGroupIds('user-1')).toEqual([]);
  });

  it('returns the internal group ids as strings', async () => {
    vi.mocked(
      UserGroupRelation.findAllUserGroupIdsRelatedToUser,
    ).mockResolvedValue([id1]);

    expect(await resolveGroupIds('user-1')).toEqual([id1.toString()]);
  });

  it('merges internal and external group ids', async () => {
    vi.mocked(
      UserGroupRelation.findAllUserGroupIdsRelatedToUser,
    ).mockResolvedValue([id1]);
    vi.mocked(
      ExternalUserGroupRelation.findAllUserGroupIdsRelatedToUser,
    ).mockResolvedValue([id2]);

    expect(new Set(await resolveGroupIds('user-1'))).toEqual(
      new Set([id1.toString(), id2.toString()]),
    );
  });

  it('deduplicates a group id present in both relations', async () => {
    vi.mocked(
      UserGroupRelation.findAllUserGroupIdsRelatedToUser,
    ).mockResolvedValue([id1]);
    vi.mocked(
      ExternalUserGroupRelation.findAllUserGroupIdsRelatedToUser,
    ).mockResolvedValue([id1]);

    expect(await resolveGroupIds('user-1')).toEqual([id1.toString()]);
  });
});
