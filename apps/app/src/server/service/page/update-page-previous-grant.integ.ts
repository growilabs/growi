import {
  GroupType,
  getIdStringForRef,
  type IGrantedGroup,
  type IUserHasId,
  PageGrant,
} from '@growi/core';
import type { HydratedDocument, Model } from 'mongoose';
import mongoose from 'mongoose';
import { vi } from 'vitest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageUpdateEventExtras } from '~/server/events/page';
import { PageGrantConflictError } from '~/server/models/errors';
import type { PageDocument, PageModel } from '~/server/models/page';
import { prisma } from '~/utils/prisma';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const PREFIX = `/update-page-previous-grant-${WORKER_ID}`;
const USERNAME = `update-page-previous-grant-${WORKER_ID}`;
const GROUP_NAME = `update-page-previous-grant-group-${WORKER_ID}`;
const OTHER_GROUP_NAME = `update-page-previous-grant-other-group-${WORKER_ID}`;

type GrantChange =
  | { readonly grant: typeof PageGrant.GRANT_PUBLIC }
  | { readonly grant: typeof PageGrant.GRANT_RESTRICTED }
  | { readonly grant: typeof PageGrant.GRANT_OWNER }
  | {
      readonly grant: typeof PageGrant.GRANT_USER_GROUP;
      readonly group?: 'other';
    };

describe('PageService.updatePage reports the grant stored right before its save', () => {
  let crowi: Crowi;
  let Page: PageModel;
  let user: HydratedDocument<IUserHasId>;
  let groupId: mongoose.Types.ObjectId;
  let otherGroupId: mongoose.Types.ObjectId;
  const updateEvents: PageUpdateEventExtras[] = [];

  const groupsFor = (change: GrantChange): IGrantedGroup[] =>
    change.grant === PageGrant.GRANT_USER_GROUP
      ? [
          {
            item: change.group === 'other' ? otherGroupId : groupId,
            type: GroupType.userGroup,
          },
        ]
      : [];

  const createPage = async (
    path: string,
    onTree: boolean,
  ): Promise<HydratedDocument<PageDocument>> => {
    if (onTree) {
      const spy = vi
        .spyOn(crowi.pageService, 'createSubOperation')
        .mockResolvedValue();
      try {
        return await crowi.pageService.create(path, 'initial body', user, {
          grant: PageGrant.GRANT_PUBLIC,
        });
      } finally {
        spy.mockRestore();
      }
    }
    // A page off the page tree is saved by the v4 process.
    return Page.create({
      path,
      grant: PageGrant.GRANT_PUBLIC,
      creator: user._id,
      lastUpdateUser: user._id,
      parent: null,
    });
  };

  const loadCopy = async (
    id: mongoose.Types.ObjectId,
  ): Promise<HydratedDocument<PageDocument>> =>
    (await Page.findById(id)) ??
    (() => {
      throw new Error('fixture page not found');
    })();

  const changeGrantOnly = (
    page: HydratedDocument<PageDocument>,
    change: GrantChange,
  ) =>
    crowi.pageService.updateGrant(page, user, {
      grant: change.grant,
      userRelatedGrantedGroups: groupsFor(change),
    });

  const changeGrantWithBody = (
    page: HydratedDocument<PageDocument>,
    change: GrantChange,
  ) =>
    crowi.pageService.updatePage(page, 'next body', 'initial body', user, {
      grant: change.grant,
      userRelatedGrantUserGroupIds: groupsFor(change),
      expectedRevisionId:
        page.revision == null ? undefined : getIdStringForRef(page.revision),
    });

  beforeAll(async () => {
    crowi = await getInstance();
    await crowi.configManager.updateConfig('app:isV5Compatible', true);
    Page = mongoose.model<PageDocument, PageModel>('Page');
    const User = mongoose.model<IUserHasId>('User');
    const UserGroup: Model<{ name: string }> = mongoose.model('UserGroup');
    const UserGroupRelation = mongoose.model('UserGroupRelation');

    vi.spyOn(crowi.pageService.pageEvent, 'emit').mockImplementation(
      (name, ...args) => {
        if (name === 'update') {
          updateEvents.push(args[2]);
        }
        return true;
      },
    );
    vi.spyOn(crowi.pageService, 'updatePageSubOperation').mockResolvedValue();

    if ((await Page.findOne({ path: '/' })) == null) {
      await Page.create({ path: '/', grant: PageGrant.GRANT_PUBLIC });
    }
    await Page.deleteMany({ path: new RegExp(`^${PREFIX}`) });

    user =
      (await User.findOne({ username: USERNAME })) ??
      (await User.create({
        name: USERNAME,
        username: USERNAME,
        email: `${USERNAME}@example.com`,
      }));
    const group =
      (await UserGroup.findOne({ name: GROUP_NAME })) ??
      (await UserGroup.create({ name: GROUP_NAME }));
    groupId = group._id;
    const otherGroup =
      (await UserGroup.findOne({ name: OTHER_GROUP_NAME })) ??
      (await UserGroup.create({ name: OTHER_GROUP_NAME }));
    otherGroupId = otherGroup._id;
    await Promise.all(
      [groupId, otherGroupId].map((id) =>
        UserGroupRelation.updateOne(
          { relatedGroup: id, relatedUser: user._id },
          {},
          { upsert: true },
        ),
      ),
    );
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    updateEvents.length = 0;
  });

  it.each<{
    name: string;
    onTree: boolean;
    initial?: GrantChange;
    first: GrantChange;
    second: GrantChange;
    save: 'grant-only' | 'with-body';
  }>([
    {
      name: 'grant-only, public to only-me, then to a group',
      onTree: true,
      first: { grant: PageGrant.GRANT_OWNER },
      second: { grant: PageGrant.GRANT_USER_GROUP },
      save: 'grant-only',
    },
    {
      name: 'grant-only, public to a group, then to only-me',
      onTree: true,
      first: { grant: PageGrant.GRANT_USER_GROUP },
      second: { grant: PageGrant.GRANT_OWNER },
      save: 'grant-only',
    },
    {
      name: 'grant-only, public to anyone with the link, then to only-me',
      onTree: true,
      first: { grant: PageGrant.GRANT_RESTRICTED },
      second: { grant: PageGrant.GRANT_OWNER },
      save: 'grant-only',
    },
    {
      name: 'grant-only, one group to another, then to only-me',
      onTree: true,
      initial: { grant: PageGrant.GRANT_USER_GROUP },
      first: { grant: PageGrant.GRANT_USER_GROUP, group: 'other' },
      second: { grant: PageGrant.GRANT_OWNER },
      save: 'grant-only',
    },
    {
      name: 'a grant-only change, then a save with a body',
      onTree: true,
      first: { grant: PageGrant.GRANT_OWNER },
      second: { grant: PageGrant.GRANT_USER_GROUP },
      save: 'with-body',
    },
    {
      name: 'grant-only on a page saved by the v4 process',
      onTree: false,
      first: { grant: PageGrant.GRANT_OWNER },
      second: { grant: PageGrant.GRANT_USER_GROUP },
      save: 'grant-only',
    },
  ])('refuses a grant change loaded before another grant change landed ($name)', async ({
    name,
    onTree,
    initial,
    first,
    second,
    save,
  }) => {
    const created = await createPage(
      `${PREFIX}/${name.replace(/[^a-z0-9]+/gi, '-')}`,
      onTree,
    );
    if (initial != null) {
      await changeGrantOnly(await loadCopy(created._id), initial);
    }
    const firstCopy = await loadCopy(created._id);
    const secondCopy = await loadCopy(created._id);

    await changeGrantOnly(firstCopy, first);
    const afterFirst = await loadCopy(created._id);
    updateEvents.length = 0;

    await expect(
      save === 'grant-only'
        ? changeGrantOnly(secondCopy, second)
        : changeGrantWithBody(secondCopy, second),
    ).rejects.toBeInstanceOf(PageGrantConflictError);

    const stored = await loadCopy(created._id);
    expect(stored.grant).toBe(first.grant);
    expect(stored.grantedGroups.map((g) => getIdStringForRef(g.item))).toEqual(
      groupsFor(first).map((g) => getIdStringForRef(g.item)),
    );
    expect(stored.revision?.toString()).toBe(afterFirst.revision?.toString());
    expect(updateEvents).toHaveLength(0);
    expect(
      await prisma.revisions.count({
        where: { pageId: created._id.toString(), body: 'next body' },
      }),
    ).toBe(0);
  });

  it('leaves the page tree as it was when a move off the tree is refused for a changed grant', async () => {
    const root = await Page.findOne({ path: '/' }).orFail();
    const path = `${PREFIX}/leaving-tree`;
    const created = await Page.create({
      path,
      grant: PageGrant.GRANT_PUBLIC,
      creator: user._id,
      lastUpdateUser: user._id,
      parent: root._id,
      descendantCount: 1,
    });
    const child = await Page.create({
      path: `${path}/child`,
      grant: PageGrant.GRANT_PUBLIC,
      creator: user._id,
      lastUpdateUser: user._id,
      parent: created._id,
    });
    const staleCopy = await loadCopy(created._id);
    await changeGrantOnly(await loadCopy(created._id), {
      grant: PageGrant.GRANT_RESTRICTED,
    });
    const treeAfterFirst = async () => ({
      pagesAtPath: (await Page.find({ path })).map((p) => p._id.toString()),
      childParent: (await loadCopy(child._id)).parent?.toString(),
    });
    const before = await treeAfterFirst();

    await expect(
      changeGrantOnly(staleCopy, { grant: PageGrant.GRANT_RESTRICTED }),
    ).rejects.toBeInstanceOf(PageGrantConflictError);

    expect(await treeAfterFirst()).toEqual(before);
    expect(before.pagesAtPath).toHaveLength(2);
  });

  it('reports the stored grant as the previous one when nothing changed it in between', async () => {
    const created = await createPage(`${PREFIX}/unraced`, true);
    await changeGrantOnly(await loadCopy(created._id), {
      grant: PageGrant.GRANT_USER_GROUP,
    });
    updateEvents.length = 0;

    await changeGrantOnly(await loadCopy(created._id), {
      grant: PageGrant.GRANT_OWNER,
    });

    expect((await loadCopy(created._id)).grant).toBe(PageGrant.GRANT_OWNER);
    expect(updateEvents).toHaveLength(1);
    expect(updateEvents[0]?.previousGrant).toBe(PageGrant.GRANT_USER_GROUP);
    expect(
      updateEvents[0]?.previousGrantedGroups?.map((g) =>
        getIdStringForRef(g.item),
      ),
    ).toEqual([groupId.toString()]);
  });

  it('changes the grant of a page stored without a grant field', async () => {
    const created = await createPage(`${PREFIX}/no-grant-field`, false);
    await Page.collection.updateOne(
      { _id: created._id },
      { $unset: { grant: '' } },
    );

    await changeGrantOnly(await loadCopy(created._id), {
      grant: PageGrant.GRANT_OWNER,
    });

    expect((await loadCopy(created._id)).grant).toBe(PageGrant.GRANT_OWNER);
    expect(updateEvents).toHaveLength(1);
    expect(updateEvents[0]?.previousGrant).toBe(PageGrant.GRANT_PUBLIC);
  });

  it('saves a body without a grant change even after another grant change landed', async () => {
    const created = await createPage(`${PREFIX}/body-only`, true);
    const staleCopy = await loadCopy(created._id);
    await changeGrantOnly(await loadCopy(created._id), {
      grant: PageGrant.GRANT_USER_GROUP,
    });

    await crowi.pageService.updatePage(
      staleCopy,
      'next body',
      'initial body',
      user,
      {
        expectedRevisionId:
          staleCopy.revision == null
            ? undefined
            : getIdStringForRef(staleCopy.revision),
      },
    );

    const stored = await loadCopy(created._id);
    expect(stored.grant).toBe(PageGrant.GRANT_USER_GROUP);
    expect(stored.grantedGroups.map((g) => getIdStringForRef(g.item))).toEqual([
      groupId.toString(),
    ]);
  });
});
