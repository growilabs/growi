import type { IUserHasId } from '@growi/core';
import mongoose from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import { UserStatus } from '~/server/models/user/conts';
import { configManager } from '~/server/service/config-manager';

import { findUserPageWriteRefusal } from './user-page-write-guard';

const OWNER_USERNAME = 'userPageWriteGuardOwner';
const OWNER_HOME = `/user/${OWNER_USERNAME}`;
const MISSING_HOME = '/user/userPageWriteGuardNobody';

describe('findUserPageWriteRefusal', () => {
  beforeAll(async () => {
    await getInstance();
    await mongoose.model<IUserHasId>('User').create({
      name: OWNER_USERNAME,
      username: OWNER_USERNAME,
      email: `${OWNER_USERNAME}@example.com`,
      status: UserStatus.STATUS_ACTIVE,
    });
  });

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await mongoose.model('User').deleteMany({ username: OWNER_USERNAME });
  });

  describe('with user pages disabled', () => {
    beforeEach(async () => {
      await configManager.updateConfigs({ 'security:disableUserPages': true });
    });

    it.each([
      ['the user list page', '/user'],
      ['a user home', OWNER_HOME],
      ['a page under a user home', `${OWNER_HOME}/new`],
    ])('refuses %s', async (_label, newPath) => {
      await expect(findUserPageWriteRefusal(newPath)).resolves.toBe(
        'user-pages-disabled',
      );
    });

    it('allows paths outside /user', async () => {
      await expect(
        findUserPageWriteRefusal('/userland/page'),
      ).resolves.toBeNull();
    });
  });

  describe('with user pages enabled', () => {
    it('allows writing under an existing user home', async () => {
      await expect(
        findUserPageWriteRefusal(`${OWNER_HOME}/new`),
      ).resolves.toBeNull();
    });

    it('refuses a new path under the home of a user who does not exist', async () => {
      await expect(
        findUserPageWriteRefusal(`${MISSING_HOME}/new`),
      ).resolves.toBe('user-home-owner-missing');
    });
  });
});
