/**
 * Seed for the vault E2E fixture.
 *
 * The configs are written straight to the DB before Crowi loads them. Users
 * and access tokens are inserted directly; the fixture pages are created
 * through the real PageService on a v5 page tree, the same way the tests
 * create their own pages.
 */

import {
  type IUser,
  type IUserHasId,
  PageGrant,
  PageStatus,
} from '@growi/core';
import mongoose, { type HydratedDocument } from 'mongoose';

import { VAULT_E2E_PAGES } from '~/features/growi-vault/__tests__/fixture-contract';
import type Crowi from '~/server/crowi';

/**
 * Output of seedVaultE2eFixture — values consumed by the provision step to
 * set `VAULT_E2E_*` env vars consumed by the integ tests.
 */
export interface SeedResult {
  readonly admin: { userId: string; username: string; pat: string };
  readonly member: { userId: string; username: string; pat: string };
}

/**
 * Writes the configs Crowi reads when it loads its config. Must run before
 * Crowi is built or `configManager.loadConfigs()` is called.
 *
 * The tests run on a v5 page tree, as GROWI does once migrated; a test that
 * exercises a v4 path switches `app:isV5Compatible` off for itself.
 */
export async function seedVaultE2eConfigs(
  vaultManagerEndpoint: string,
  internalSecret: string,
): Promise<void> {
  const configs: Record<string, unknown> = {
    'app:vaultEnabled': true,
    'app:vaultManagerEndpoint': vaultManagerEndpoint,
    'app:vaultManagerInternalSecret': internalSecret,
    'app:isV5Compatible': true,
  };
  await mongoose.connection.db.collection('configs').bulkWrite(
    Object.entries(configs).map(([key, value]) => ({
      updateOne: {
        filter: { key },
        update: { $set: { value: JSON.stringify(value) } },
        upsert: true,
      },
    })),
  );
}

/**
 * Seeds the users, their access tokens and the fixture pages. Must run after
 * Crowi is built and its configs are loaded.
 */
export async function seedVaultE2eFixture(crowi: Crowi): Promise<SeedResult> {
  const User = mongoose.model<IUser>('User');
  const [admin, member] = await User.insertMany([
    {
      name: 'Vault E2E Admin',
      username: 'vault-e2e-admin',
      email: 'vault-e2e-admin@example.invalid',
      admin: true,
      status: 2, // STATUS_ACTIVE
    },
    {
      name: 'Vault E2E Member',
      username: 'vault-e2e-member',
      email: 'vault-e2e-member@example.invalid',
      admin: false,
      status: 2,
    },
  ]);

  // Use AccessToken.generateToken so the same hashing logic the auth
  // middleware exercises is what we seed.
  const { AccessToken } = await import('~/server/models/access-token');
  const exp = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const adminPat = await AccessToken.generateToken(
    admin._id,
    exp,
    ['read:features:page'],
    'vault-e2e-admin-pat',
  );
  const memberPat = await AccessToken.generateToken(
    member._id,
    exp,
    ['read:features:page'],
    'vault-e2e-member-pat',
  );

  // PageService takes the user as the API hands it over, with a plain id.
  const creator = await User.findById(admin._id)
    .orFail()
    .lean<IUserHasId>()
    .exec();
  await seedRootPage(admin);
  await crowi.pageService.create(
    VAULT_E2E_PAGES.publicDeep.path,
    VAULT_E2E_PAGES.publicDeep.body,
    creator,
    { grant: PageGrant.GRANT_PUBLIC },
  );
  await crowi.pageService.create(
    VAULT_E2E_PAGES.adminOnly.path,
    VAULT_E2E_PAGES.adminOnly.body,
    creator,
    { grant: PageGrant.GRANT_OWNER },
  );

  return {
    admin: {
      userId: admin._id.toString(),
      username: admin.username,
      pat: adminPat.token,
    },
    member: {
      userId: member._id.toString(),
      username: member.username,
      pat: memberPat.token,
    },
  };
}

/** The root page every v5 page tree hangs from; PageService never creates it. */
async function seedRootPage(creator: HydratedDocument<IUser>): Promise<void> {
  const pageId = new mongoose.Types.ObjectId();
  const revisionId = new mongoose.Types.ObjectId();
  await mongoose.connection.db.collection('revisions').insertOne({
    _id: revisionId,
    pageId,
    body: VAULT_E2E_PAGES.publicRoot.body,
    format: 'markdown',
    author: creator._id,
    createdAt: new Date(),
  });
  await mongoose.connection.db.collection('pages').insertOne({
    _id: pageId,
    path: VAULT_E2E_PAGES.publicRoot.path,
    parent: null,
    descendantCount: 0,
    isEmpty: false,
    status: PageStatus.STATUS_PUBLISHED,
    grant: PageGrant.GRANT_PUBLIC,
    grantedUsers: [],
    grantedGroups: [],
    revision: revisionId,
    creator: creator._id,
    lastUpdateUser: creator._id,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}
