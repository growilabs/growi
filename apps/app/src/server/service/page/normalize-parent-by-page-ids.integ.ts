import type { IUser } from '@growi/core';
import mongoose, { type HydratedDocument, type Model } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';

describe('PageService.normalizeParentByPageIds()', () => {
  let crowi: Crowi;
  let Page: PageModel;
  let User: Model<IUser>;

  let owner: HydratedDocument<IUser>;
  let nonViewer: HydratedDocument<IUser>;
  let rootPageId: mongoose.Types.ObjectId;

  beforeAll(async () => {
    crowi = await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    User = mongoose.model('User');
    await crowi.configManager.updateConfig('app:isV5Compatible', true);

    [owner, nonViewer] = await User.create([
      {
        name: 'npbpiOwner',
        username: 'npbpiOwner',
        email: 'npbpiOwner@example.com',
      },
      {
        name: 'npbpiNonViewer',
        username: 'npbpiNonViewer',
        email: 'npbpiNonViewer@example.com',
      },
    ]);

    const rootPage =
      (await Page.findOne({ path: '/' })) ??
      (await Page.create({ path: '/', grant: Page.GRANT_PUBLIC }));
    rootPageId = rootPage._id;
  });

  /**
   * A public on-tree page with an owner-only child left as v4.5 created it:
   * the child has no `parent` / `descendantCount` field at all.
   */
  const createLegacyOwnerOnlyPageUnderPublicPage = async (
    pathPrefix: string,
  ) => {
    const publicPageId = new mongoose.Types.ObjectId();
    const legacyPageId = new mongoose.Types.ObjectId();

    await Page.create({
      _id: publicPageId,
      path: pathPrefix,
      grant: Page.GRANT_PUBLIC,
      parent: rootPageId,
      descendantCount: 0,
    });
    await Page.updateOne({ _id: rootPageId }, { $inc: { descendantCount: 1 } });
    await Page.collection.insertOne({
      _id: legacyPageId,
      path: `${pathPrefix}/private-old`,
      status: 'published',
      grant: Page.GRANT_OWNER,
      grantedUsers: [owner._id],
      grantedGroups: [],
      creator: owner._id,
      lastUpdateUser: owner._id,
    });

    return { publicPageId, legacyPageId };
  };

  const snapshot = async (
    legacyPageId: mongoose.Types.ObjectId,
    publicPageId: mongoose.Types.ObjectId,
  ) => {
    const [legacyPage, publicPage, rootPage] = await Promise.all([
      Page.collection.findOne({ _id: legacyPageId }),
      Page.collection.findOne({ _id: publicPageId }),
      Page.collection.findOne({ _id: rootPageId }),
    ]);
    return {
      legacyPageParent: legacyPage?.parent,
      publicPageDescendantCount: publicPage?.descendantCount,
      rootPageDescendantCount: rootPage?.descendantCount,
    };
  };

  it('does not normalize a page the user cannot view', async () => {
    const { publicPageId, legacyPageId } =
      await createLegacyOwnerOnlyPageUnderPublicPage('/npbpi-non-viewer');
    const before = await snapshot(legacyPageId, publicPageId);

    await expect(
      crowi.pageService.normalizeParentByPageIds([legacyPageId], nonViewer),
    ).rejects.toThrow();

    expect(await snapshot(legacyPageId, publicPageId)).toStrictEqual(before);
  });

  it('normalizes only the viewable pages when viewable and non-viewable ids are mixed', async () => {
    const { publicPageId, legacyPageId: othersLegacyPageId } =
      await createLegacyOwnerOnlyPageUnderPublicPage('/npbpi-mixed');
    const ownLegacyPageId = new mongoose.Types.ObjectId();
    await Page.collection.insertOne({
      _id: ownLegacyPageId,
      path: '/npbpi-mixed/own-old',
      status: 'published',
      grant: Page.GRANT_OWNER,
      grantedUsers: [nonViewer._id],
      grantedGroups: [],
      creator: nonViewer._id,
      lastUpdateUser: nonViewer._id,
    });
    const before = await snapshot(othersLegacyPageId, publicPageId);

    await crowi.pageService.normalizeParentByPageIds(
      [othersLegacyPageId, ownLegacyPageId],
      nonViewer,
    );

    const after = await snapshot(othersLegacyPageId, publicPageId);
    const ownLegacyPage = await Page.collection.findOne({
      _id: ownLegacyPageId,
    });
    expect(after.legacyPageParent).toBeUndefined();
    expect(ownLegacyPage?.parent).toStrictEqual(publicPageId);
    // Only the viewer's own page is counted
    expect(after.publicPageDescendantCount).toBe(
      (before.publicPageDescendantCount ?? 0) + 1,
    );
    expect(after.rootPageDescendantCount).toBe(
      (before.rootPageDescendantCount ?? 0) + 1,
    );
  });

  it('normalizes the page when the owner requests it', async () => {
    const { publicPageId, legacyPageId } =
      await createLegacyOwnerOnlyPageUnderPublicPage('/npbpi-owner');
    const before = await snapshot(legacyPageId, publicPageId);

    await crowi.pageService.normalizeParentByPageIds([legacyPageId], owner);

    const after = await snapshot(legacyPageId, publicPageId);
    expect(after.legacyPageParent).toStrictEqual(publicPageId);
    expect(after.publicPageDescendantCount).toBe(
      (before.publicPageDescendantCount ?? 0) + 1,
    );
    expect(after.rootPageDescendantCount).toBe(
      (before.rootPageDescendantCount ?? 0) + 1,
    );
  });
});
