import { type IUserHasId, PageGrant } from '@growi/core';
import mongoose, { type HydratedDocument } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import { configManager } from '~/server/service/config-manager';
import { isDisabledUserPagePath } from '~/server/service/page/is-disabled-user-page-path';

import type { PageDocument, PageModel } from './page';
import UserGroup from './user-group';
import UserGroupRelation from './user-group-relation';

const OWNER = 'viewerScopeOwner';

interface Fixture {
  readonly path: string;
  readonly grant: PageGrant;
  readonly status?: 'deleted';
}

// Public pages at every path of the table, plus pages with the other grants
// that show the grant check still decides who sees what, inside and outside
// /user. Only the owner belongs to the group.
const FIXTURES: readonly Fixture[] = [
  { path: '/user', grant: PageGrant.GRANT_PUBLIC },
  { path: '/user/a', grant: PageGrant.GRANT_PUBLIC },
  { path: '/user/a/b', grant: PageGrant.GRANT_PUBLIC },
  { path: '/users', grant: PageGrant.GRANT_PUBLIC },
  { path: '/user2', grant: PageGrant.GRANT_PUBLIC },
  { path: '/trash/user/a', grant: PageGrant.GRANT_PUBLIC, status: 'deleted' },
  { path: `/user/${OWNER}/private`, grant: PageGrant.GRANT_OWNER },
  { path: `/users/${OWNER}/private`, grant: PageGrant.GRANT_OWNER },
  { path: `/user/${OWNER}/link`, grant: PageGrant.GRANT_RESTRICTED },
  { path: `/users/${OWNER}/link`, grant: PageGrant.GRANT_RESTRICTED },
  { path: `/users/${OWNER}/group`, grant: PageGrant.GRANT_USER_GROUP },
];

type ViewerKey = 'admin' | 'owner' | 'other' | 'guest';
const VIEWER_KEYS: readonly ViewerKey[] = ['admin', 'owner', 'other', 'guest'];

describe('Page viewer scope with security:disableUserPages', () => {
  let Page: PageModel;
  const viewers = new Map<ViewerKey, IUserHasId | null>();
  let ownerGroupId: string;
  const seeded = new Map<string, HydratedDocument<PageDocument>>();

  const seededId = (fixture: Fixture): string =>
    String(seeded.get(fixture.path)?._id);

  const allSeededIds = (): string[] => FIXTURES.map(seededId);

  const idsOf = (pages: readonly { _id: unknown }[]): Set<string> =>
    new Set(pages.map((page) => String(page._id)));

  // Each entry answers "which seeded pages does this viewer get back?".
  type VisibleIds = (viewer: IUserHasId | null) => Promise<Set<string>>;

  const collectPerFixture = async (
    isVisible: (fixture: Fixture) => Promise<boolean>,
  ): Promise<Set<string>> => {
    const results = await Promise.all(FIXTURES.map(isVisible));
    return new Set(FIXTURES.filter((_, i) => results[i]).map(seededId));
  };

  // The middle column says whether the finder also returns pages restricted to
  // anyone with the link.
  const UPPER_LAYER: ReadonlyArray<readonly [string, boolean, VisibleIds]> = [
    [
      'findByIdAndViewer',
      true,
      (viewer) =>
        collectPerFixture(
          async (f) =>
            (await Page.findByIdAndViewer(seededId(f), viewer)) != null,
        ),
    ],
    [
      'countByIdAndViewer',
      true,
      (viewer) =>
        collectPerFixture(
          async (f) =>
            (await Page.countByIdAndViewer(seededId(f), viewer)) === 1,
        ),
    ],
    [
      'findByIdsAndViewer',
      false,
      async (viewer) =>
        idsOf(await Page.findByIdsAndViewer(allSeededIds(), viewer)),
    ],
    // Other test files in the same worker may leave pages at these paths, so
    // the path finders are checked for the seeded id, not for exact results.
    [
      'findByPathAndViewer (find)',
      false,
      (viewer) =>
        collectPerFixture(async (f) =>
          idsOf(
            await Page.findByPathAndViewer(f.path, viewer, null, false),
          ).has(seededId(f)),
        ),
    ],
    [
      'findByPathAndViewer (findOne)',
      true,
      (viewer) =>
        collectPerFixture(
          async (f) =>
            (await Page.findByPathAndViewer(f.path, viewer, null, true)) !=
            null,
        ),
    ],
    [
      'countByPathAndViewer',
      false,
      (viewer) =>
        collectPerFixture(
          async (f) => (await Page.countByPathAndViewer(f.path, viewer)) > 0,
        ),
    ],
    [
      'PageQueryBuilder.addViewerCondition',
      false,
      async (viewer) => {
        const builder = new Page.PageQueryBuilder(
          Page.find({ _id: { $in: allSeededIds() } }),
        );
        await builder.addViewerCondition(viewer);
        return idsOf(await builder.query.exec());
      },
    ],
  ];

  const isGranted = (
    fixture: Fixture,
    viewerKey: ViewerKey,
    includesLinkPages: boolean,
  ): boolean => {
    switch (fixture.grant) {
      case PageGrant.GRANT_PUBLIC:
        return true;
      case PageGrant.GRANT_RESTRICTED:
        return includesLinkPages;
      default:
        return viewerKey === 'owner';
    }
  };

  // Seeded pages the grant alone lets this viewer see.
  const grantedIds = (
    viewerKey: ViewerKey,
    includesLinkPages: boolean,
  ): Set<string> =>
    new Set(
      FIXTURES.filter((f) => isGranted(f, viewerKey, includesLinkPages)).map(
        seededId,
      ),
    );

  const setUserPagesDisabled = async (disabled: boolean): Promise<void> => {
    await configManager.updateConfigs({
      'security:disableUserPages': disabled,
    });
  };

  beforeAll(async () => {
    await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');

    const User = mongoose.model<IUserHasId>('User');
    const [admin, owner, other] = await User.insertMany([
      {
        name: 'viewerScopeAdmin',
        username: 'viewerScopeAdmin',
        email: 'viewerScopeAdmin@example.com',
        admin: true,
      },
      { name: OWNER, username: OWNER, email: `${OWNER}@example.com` },
      {
        name: 'viewerScopeOther',
        username: 'viewerScopeOther',
        email: 'viewerScopeOther@example.com',
      },
    ]);
    viewers.set('admin', admin);
    viewers.set('owner', owner);
    viewers.set('other', other);
    viewers.set('guest', null);

    const group = await UserGroup.create({ name: 'viewerScopeGroup' });
    ownerGroupId = String(group._id);
    await UserGroupRelation.create({
      relatedGroup: group._id,
      relatedUser: owner._id,
    });

    const pages = await Page.insertMany(
      FIXTURES.map((f) => ({
        path: f.path,
        grant: f.grant,
        grantedUsers: f.grant === PageGrant.GRANT_OWNER ? [owner._id] : [],
        grantedGroups:
          f.grant === PageGrant.GRANT_USER_GROUP
            ? [{ item: group._id, type: 'UserGroup' }]
            : [],
        creator: owner._id,
        status: f.status,
      })),
    );
    pages.forEach((page, i) => {
      seeded.set(FIXTURES[i].path, page);
    });
  });

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await Page.deleteMany({ _id: { $in: allSeededIds() } });
    await UserGroupRelation.deleteMany({ relatedGroup: ownerGroupId });
    await UserGroup.deleteMany({ _id: ownerGroupId });
    await mongoose.model('User').deleteMany({
      username: { $in: ['viewerScopeAdmin', OWNER, 'viewerScopeOther'] },
    });
  });

  describe.each(UPPER_LAYER)('%s', (_name, includesLinkPages, visibleIds) => {
    it.each(
      VIEWER_KEYS,
    )('hides /user and the pages below it from %s while the setting is on', async (viewerKey) => {
      await setUserPagesDisabled(true);

      const expected = new Set(
        FIXTURES.filter((f) => !isDisabledUserPagePath(f.path))
          .map(seededId)
          .filter((id) => grantedIds(viewerKey, includesLinkPages).has(id)),
      );
      expect(await visibleIds(viewers.get(viewerKey) ?? null)).toEqual(
        expected,
      );
    });

    it.each(
      VIEWER_KEYS,
    )('returns what the grant allows %s while the setting is off', async (viewerKey) => {
      await setUserPagesDisabled(false);

      expect(await visibleIds(viewers.get(viewerKey) ?? null)).toEqual(
        grantedIds(viewerKey, includesLinkPages),
      );
    });
  });

  it('returns user pages again once the setting is turned back off', async () => {
    const userPage = seededId(FIXTURES[1]);
    const owner = viewers.get('owner') ?? null;

    await setUserPagesDisabled(true);
    expect(await Page.findByIdAndViewer(userPage, owner)).toBeNull();

    await setUserPagesDisabled(false);
    expect(String((await Page.findByIdAndViewer(userPage, owner))?._id)).toBe(
      userPage,
    );
  });

  // The grant-only filters stay blind to the setting: descendant operations
  // and parent creation rely on them seeing user pages.
  describe('grant-only filters', () => {
    const LOWER_LAYER: ReadonlyArray<readonly [string, VisibleIds]> = [
      [
        'addConditionToFilteringByViewer',
        async (viewer) => {
          const builder = new Page.PageQueryBuilder(
            Page.find({ _id: { $in: allSeededIds() } }),
          );
          const groups =
            viewer === viewers.get('owner') ? [ownerGroupId] : null;
          builder.addConditionToFilteringByViewer(viewer, groups);
          return idsOf(await builder.query.exec());
        },
      ],
      [
        'addConditionToFilteringByViewerToEdit',
        async (viewer) => {
          const builder = new Page.PageQueryBuilder(
            Page.find({ _id: { $in: allSeededIds() } }),
          );
          await Page.addConditionToFilteringByViewerToEdit(builder, viewer);
          return idsOf(await builder.query.exec());
        },
      ],
    ];

    describe.each(LOWER_LAYER)('%s', (_name, visibleIds) => {
      it.each(
        VIEWER_KEYS,
      )('still returns user pages to %s while the setting is on', async (viewerKey) => {
        await setUserPagesDisabled(true);

        expect(await visibleIds(viewers.get(viewerKey) ?? null)).toEqual(
          grantedIds(viewerKey, false),
        );
      });
    });
  });
});
