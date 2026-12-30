/**
 * The system processes that create and delete a user's home page keep working
 * while security:disableUserPages is on: they do not go through the viewer
 * condition the setting is enforced in.
 *
 * Registration runs the real User.createUser, which creates the home page
 * through ensureUserHomepage and the real page service. Deletion calls
 * deleteCompletelyUserHomeBySystem directly: the user-removal route
 * (DELETE /_api/v3/users/:id/remove) fires it without awaiting it, behind two
 * admin settings, and does nothing else with the home page.
 */

import type { IPage, IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import { ConfigSource } from '@growi/core/dist/interfaces';
import mongoose, { type HydratedDocument } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import PageOperation from '~/server/models/page-operation';
import { UserStatus } from '~/server/models/user/conts';
import { prisma } from '~/utils/prisma';

import { deleteCompletelyUserHomeBySystem } from './delete-completely-user-home-by-system';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const REGISTERED_NAME = `homepage-user-pages-registered-${WORKER_ID}`;
const REMOVED_NAME = `homepage-user-pages-removed-${WORKER_ID}`;
const USERNAMES = [REGISTERED_NAME, REMOVED_NAME];
const homepagePathOf = (username: string) => `/user/${username}`;
const fixturePathPattern = new RegExp(`^/user/(${USERNAMES.join('|')})(/|$)`);

describe('user home page system processes with security:disableUserPages on', () => {
  let crowi: Crowi;
  let Page: PageModel;
  // biome-ignore lint/suspicious/noExplicitAny: the User model is untyped JS
  let User: any;
  let disableUserPagesInDbBefore: boolean | undefined;
  let isV5CompatibleInDbBefore: boolean | undefined;
  let rootPageCreatedHere: HydratedDocument<PageDocument> | null = null;
  // The /user page as this file found it; a home page deletion can remove it.
  let usersTopPageBefore: IPage | null;

  /**
   * Run `act` with every page creation's sub operation held back, then run
   * those sub operations to completion, so no background write outlives it.
   */
  const withCreationSettled = async (act: () => Promise<unknown>) => {
    const createSubOperationSpy = vi
      .spyOn(crowi.pageService, 'createSubOperation')
      .mockResolvedValue();
    let calls: Parameters<typeof crowi.pageService.createSubOperation>[];
    try {
      await act();
    } finally {
      calls = [...createSubOperationSpy.mock.calls] as Parameters<
        typeof crowi.pageService.createSubOperation
      >[];
      createSubOperationSpy.mockRestore();
    }
    await Promise.all(
      calls.map((args) => crowi.pageService.createSubOperation(...args)),
    );
  };

  const registerUser = (username: string) =>
    withCreationSettled(() =>
      User.createUser(
        username,
        username,
        `${username}@example.com`,
        'password',
        'en_US',
        UserStatus.STATUS_ACTIVE,
      ),
    );

  const setUserPagesDisabled = (value: boolean) =>
    crowi.configManager.updateConfigs({ 'security:disableUserPages': value });

  const removeFixtures = async (): Promise<void> => {
    const pageIds = (
      await Page.find({ path: fixturePathPattern }, { _id: 1 })
    ).map((page) => String(page._id));
    await prisma.revisions.deleteMany({ where: { pageId: { in: pageIds } } });
    await Page.deleteMany({ _id: { $in: pageIds } });
    await PageOperation.deleteMany({ fromPath: fixturePathPattern });
    await User.deleteMany({ username: { $in: USERNAMES } });
  };

  beforeAll(async () => {
    crowi = await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    User = mongoose.model('User');

    disableUserPagesInDbBefore = crowi.configManager.getConfig(
      'security:disableUserPages',
      ConfigSource.db,
    );
    // Installed instances run v5, where a home page hangs under /user.
    isV5CompatibleInDbBefore = crowi.configManager.getConfig(
      'app:isV5Compatible',
      ConfigSource.db,
    );
    await crowi.configManager.updateConfig('app:isV5Compatible', true);

    if ((await Page.findOne({ path: '/' })) == null) {
      rootPageCreatedHere = await Page.create({
        path: '/',
        grant: PageGrant.GRANT_PUBLIC,
      });
    }
    await removeFixtures();
    usersTopPageBefore = await Page.findOne({ path: '/user' }).lean();
  });

  afterEach(async () => {
    await crowi.configManager.updateConfigs(
      { 'security:disableUserPages': disableUserPagesInDbBefore },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await removeFixtures();
    // Put /user back the way this file found it, for the other files sharing
    // this worker's database.
    await Page.deleteMany({ path: '/user' });
    if (usersTopPageBefore != null) {
      await Page.collection.insertOne(usersTopPageBefore);
    }
    if (rootPageCreatedHere != null) {
      await Page.deleteOne({ _id: rootPageCreatedHere._id });
    }
    await crowi.configManager.updateConfigs(
      { 'app:isV5Compatible': isV5CompatibleInDbBefore },
      { removeIfUndefined: true },
    );
  });

  it('creates the home page of a newly registered user under /user', async () => {
    await setUserPagesDisabled(true);

    await registerUser(REGISTERED_NAME);

    const user: IUserHasId = await User.findOne({ username: REGISTERED_NAME });
    const homepage = await Page.findOne({
      path: homepagePathOf(REGISTERED_NAME),
    });
    const usersTopPages = await Page.find({ path: '/user' });
    expect(homepage).not.toBeNull();
    expect(homepage?.isEmpty).toBe(false);
    expect(String(homepage?.creator)).toBe(String(user._id));
    expect(usersTopPages).toHaveLength(1);
    expect(String(homepage?.parent)).toBe(String(usersTopPages[0]._id));
    // The setting was in effect: the viewer-filtered lookup hides the page.
    expect(
      await Page.findByPathAndViewer(
        homepagePathOf(REGISTERED_NAME),
        user,
        null,
        true,
      ),
    ).toBeNull();
  });

  it('deletes the home page of a user, and the pages below it, completely', async () => {
    await registerUser(REMOVED_NAME);
    const user = await User.findOne({ username: REMOVED_NAME });
    await withCreationSettled(() =>
      crowi.pageService.create(
        `${homepagePathOf(REMOVED_NAME)}/memo`,
        'body',
        user,
        {},
      ),
    );
    await setUserPagesDisabled(true);
    // The setting is in effect: the viewer-filtered lookup hides the page.
    expect(
      await Page.findByPathAndViewer(
        homepagePathOf(REMOVED_NAME),
        user,
        null,
        true,
      ),
    ).toBeNull();

    await deleteCompletelyUserHomeBySystem(
      homepagePathOf(REMOVED_NAME),
      crowi.pageService,
    );

    expect(
      await Page.find({
        path: {
          $in: [
            homepagePathOf(REMOVED_NAME),
            `${homepagePathOf(REMOVED_NAME)}/memo`,
          ],
        },
      }),
    ).toEqual([]);
  });
});
