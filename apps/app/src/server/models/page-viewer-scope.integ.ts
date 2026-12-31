import { type IUserHasId, PageGrant } from '@growi/core';
import mongoose, { type HydratedDocument } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import { configManager } from '~/server/service/config-manager';
import { findPageAndMetaDataByViewer } from '~/server/service/page/find-page-and-meta-data-by-viewer';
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
  let crowi: Crowi;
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

  // What the grant lets a finder return besides public pages: pages restricted
  // to anyone with the link ('withLink'), or, under the default list policy,
  // every owner- and group-restricted page ('list').
  type GrantScope = 'viewer' | 'withLink' | 'list';

  const UPPER_LAYER: ReadonlyArray<readonly [string, GrantScope, VisibleIds]> =
    [
      [
        'findByIdAndViewer',
        'withLink',
        (viewer) =>
          collectPerFixture(
            async (f) =>
              (await Page.findByIdAndViewer(seededId(f), viewer)) != null,
          ),
      ],
      [
        'countByIdAndViewer',
        'withLink',
        (viewer) =>
          collectPerFixture(
            async (f) =>
              (await Page.countByIdAndViewer(seededId(f), viewer)) === 1,
          ),
      ],
      [
        'findByIdsAndViewer',
        'viewer',
        async (viewer) =>
          idsOf(await Page.findByIdsAndViewer(allSeededIds(), viewer)),
      ],
      // Other test files in the same worker may leave pages at these paths, so
      // the path finders are checked for the seeded id, not for exact results.
      [
        'findByPathAndViewer (find)',
        'viewer',
        (viewer) =>
          collectPerFixture(async (f) =>
            idsOf(
              await Page.findByPathAndViewer(f.path, viewer, null, false),
            ).has(seededId(f)),
          ),
      ],
      [
        'findByPathAndViewer (findOne)',
        'withLink',
        (viewer) =>
          collectPerFixture(
            async (f) =>
              (await Page.findByPathAndViewer(f.path, viewer, null, true)) !=
              null,
          ),
      ],
      [
        'countByPathAndViewer',
        'viewer',
        (viewer) =>
          collectPerFixture(
            async (f) => (await Page.countByPathAndViewer(f.path, viewer)) > 0,
          ),
      ],
      [
        'PageQueryBuilder.addViewerCondition',
        'viewer',
        async (viewer) => {
          const builder = new Page.PageQueryBuilder(
            Page.find({ _id: { $in: allSeededIds() } }),
          );
          await builder.addViewerCondition(viewer);
          return idsOf(await builder.query.exec());
        },
      ],
      [
        'addConditionToFilteringByViewerForList',
        'list',
        async (viewer) => {
          const builder = new Page.PageQueryBuilder(
            Page.find({ _id: { $in: allSeededIds() } }),
          );
          await Page.addConditionToFilteringByViewerForList(
            builder,
            viewer,
            false,
          );
          return idsOf(await builder.query.exec());
        },
      ],
      [
        'isAccessiblePageByViewer',
        'withLink',
        (viewer) =>
          collectPerFixture((f) =>
            Page.isAccessiblePageByViewer(seededId(f), viewer),
          ),
      ],
    ];

  const isGranted = (
    fixture: Fixture,
    viewerKey: ViewerKey,
    scope: GrantScope,
  ): boolean => {
    switch (fixture.grant) {
      case PageGrant.GRANT_PUBLIC:
        return true;
      case PageGrant.GRANT_RESTRICTED:
        return scope === 'withLink';
      default:
        return scope === 'list' || viewerKey === 'owner';
    }
  };

  // Seeded pages the grant alone lets this viewer see.
  const grantedIds = (viewerKey: ViewerKey, scope: GrantScope): Set<string> =>
    new Set(
      FIXTURES.filter((f) => isGranted(f, viewerKey, scope)).map(seededId),
    );

  const setUserPagesDisabled = async (disabled: boolean): Promise<void> => {
    await configManager.updateConfigs({
      'security:disableUserPages': disabled,
    });
  };

  beforeAll(async () => {
    crowi = await getInstance();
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
        // page info for a non-empty page reads its latest revision id
        revision: new mongoose.Types.ObjectId(),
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

  describe.each(UPPER_LAYER)('%s', (_name, scope, visibleIds) => {
    it.each(
      VIEWER_KEYS,
    )('hides /user and the pages below it from %s while the setting is on', async (viewerKey) => {
      await setUserPagesDisabled(true);

      const expected = new Set(
        FIXTURES.filter((f) => !isDisabledUserPagePath(f.path))
          .map(seededId)
          .filter((id) => grantedIds(viewerKey, scope).has(id)),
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
        grantedIds(viewerKey, scope),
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

  describe('findPageAndMetaDataByViewer on the share-link branch', () => {
    const findBySharedLink = (fixture: Fixture) =>
      findPageAndMetaDataByViewer(crowi.pageService, crowi.pageGrantService, {
        pageId: seededId(fixture),
        path: null,
        isSharedPage: true,
      });

    // What the viewer branch answers a guest for an existing owner-only page.
    const answerForUnviewablePage = () =>
      findPageAndMetaDataByViewer(crowi.pageService, crowi.pageGrantService, {
        pageId: String(seeded.get(`/users/${OWNER}/private`)?._id),
        path: null,
      });

    it('answers a user page like an unviewable page while the setting is on', async () => {
      await setUserPagesDisabled(true);
      const unviewable = await answerForUnviewablePage();
      expect(unviewable.data).toBeNull();

      const results = await Promise.all(FIXTURES.map(findBySharedLink));
      FIXTURES.forEach((fixture, i) => {
        if (isDisabledUserPagePath(fixture.path)) {
          expect(results[i], fixture.path).toEqual(unviewable);
        } else {
          expect(String(results[i].data?._id), fixture.path).toBe(
            seededId(fixture),
          );
        }
      });
    });

    it('returns every page while the setting is off', async () => {
      await setUserPagesDisabled(false);

      const results = await Promise.all(FIXTURES.map(findBySharedLink));
      FIXTURES.forEach((fixture, i) => {
        expect(String(results[i].data?._id), fixture.path).toBe(
          seededId(fixture),
        );
      });
    });
  });

  describe('lists built on the list filter', () => {
    const isUnderUserRoot = (path: string): boolean =>
      path === '/user' || path.startsWith('/user/');

    // Other test files in the same worker may leave pages in these lists, so
    // only the seeded pages are compared.
    const LISTS: ReadonlyArray<
      readonly [
        string,
        (viewer: IUserHasId | null) => Promise<{ pages: { _id: unknown }[] }>,
      ]
    > = [
      [
        'findListWithDescendants from /',
        (viewer) => Page.findListWithDescendants('/', viewer),
      ],
      [
        'findRecentUpdatedPages from /',
        (viewer) =>
          Page.findRecentUpdatedPages('/', viewer, {
            offset: 0,
            limit: 1000,
            includeWipPage: true,
            includeTrashed: false,
            isRegExpEscapedFromPath: true,
            sort: 'updatedAt',
            desc: -1,
            hideRestrictedByOwner: false,
            hideRestrictedByGroup: false,
          }),
      ],
      [
        'findListByCreator',
        (viewer) => Page.findListByCreator(viewers.get('owner'), viewer, {}),
      ],
    ];

    const listedSeededPaths = async (
      list: (
        viewer: IUserHasId | null,
      ) => Promise<{ pages: { _id: unknown }[] }>,
      viewerKey: ViewerKey,
    ): Promise<string[]> => {
      const { pages } = await list(viewers.get(viewerKey) ?? null);
      const listedIds = idsOf(pages);
      return FIXTURES.filter((f) => listedIds.has(seededId(f))).map(
        (f) => f.path,
      );
    };

    describe.each(LISTS)('%s', (_name, list) => {
      it.each(
        VIEWER_KEYS,
      )('lists no user page to %s while the setting is on', async (viewerKey) => {
        await setUserPagesDisabled(true);

        const paths = await listedSeededPaths(list, viewerKey);
        expect(paths.filter(isUnderUserRoot)).toEqual([]);
        expect(paths).toEqual(expect.arrayContaining(['/users', '/user2']));
      });

      it.each(
        VIEWER_KEYS,
      )('lists the public user pages to %s while the setting is off', async (viewerKey) => {
        await setUserPagesDisabled(false);

        expect(await listedSeededPaths(list, viewerKey)).toEqual(
          expect.arrayContaining(['/user', '/user/a', '/user/a/b']),
        );
      });
    });

    describe('findManageableListWithDescendants on a page restricted to anyone with the link', () => {
      const manageablePaths = async (targetPath: string): Promise<string[]> => {
        const pages: { path: string }[] =
          await Page.findManageableListWithDescendants(
            seeded.get(targetPath),
            viewers.get('owner'),
          );
        return pages.map((page) => page.path);
      };

      it('leaves out a user page while the setting is on', async () => {
        await setUserPagesDisabled(true);

        expect(await manageablePaths(`/user/${OWNER}/link`)).toEqual([]);
        expect(await manageablePaths(`/users/${OWNER}/link`)).toEqual([
          `/users/${OWNER}/link`,
        ]);
      });

      it('includes a user page while the setting is off', async () => {
        await setUserPagesDisabled(false);

        expect(await manageablePaths(`/user/${OWNER}/link`)).toEqual([
          `/user/${OWNER}/link`,
        ]);
      });
    });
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
          grantedIds(viewerKey, 'viewer'),
        );
      });
    });
  });
});
