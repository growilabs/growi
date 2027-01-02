import { type IUserHasId, PageGrant } from '@growi/core';
import type { Document, WithId } from 'mongodb';
import type { HydratedDocument, Model } from 'mongoose';
import mongoose from 'mongoose';
import { vi } from 'vitest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import { setup } from './tag';

describe('tags.update', () => {
  let crowi: Crowi;
  let Page: PageModel;
  let User: Model<IUserHasId>;

  const findOrCreateUser = async (username: string) =>
    (await User.findOne({ username })) ??
    (await User.create({
      name: username,
      username,
      email: `${username}@example.com`,
    }));

  const createPage = async (
    path: string,
    body: string,
    user: HydratedDocument<IUserHasId>,
    options = {},
  ) => {
    const mockedCreateSubOperation = vi
      .spyOn(crowi.pageService, 'createSubOperation')
      .mockReturnValue(Promise.resolve());
    try {
      return await crowi.pageService.create(path, body, user, options);
    } finally {
      mockedCreateSubOperation.mockRestore();
    }
  };

  const callUpdate = async (
    user: HydratedDocument<IUserHasId>,
    body: Record<string, unknown>,
  ) => {
    const json = vi.fn();
    const { update } = setup(crowi, undefined).api;
    await update({ body, user }, { json, locals: { activity: { _id: 'a' } } });
    return JSON.stringify(json.mock.calls[0][0]);
  };

  const latestRevisionOf = (pageId: string) =>
    prisma.revisions.findFirst({
      where: { pageId },
      orderBy: { createdAt: 'desc' },
    });

  const latestBodyOf = async (pageId: string) =>
    (await latestRevisionOf(pageId))?.body;

  beforeAll(async () => {
    crowi = await getInstance();
    await crowi.configManager.updateConfig('app:isV5Compatible', true);

    User = mongoose.model<IUserHasId>('User');
    Page = mongoose.model<PageDocument, PageModel>('Page');

    vi.spyOn(crowi.pageService.pageEvent, 'emit').mockReturnValue(true);
    vi.spyOn(crowi.pageService, 'updatePageSubOperation').mockResolvedValue();
    vi.spyOn(crowi.events.activity, 'emit').mockReturnValue(true);

    if ((await Page.findOne({ path: '/' })) == null) {
      await Page.create({ path: '/', grant: Page.GRANT_PUBLIC });
    }
  });

  it('keeps the page body when the revision of the same page is given', async () => {
    const user = await findOrCreateUser('tagUpdateOwnRevisionUser');
    const page = await createPage('/tag-update-own', 'own body', user);

    const response = await callUpdate(user, {
      pageId: page._id.toString(),
      tags: ['t1'],
      revisionId: (await latestRevisionOf(page._id.toString()))?.id,
    });

    expect(response).toContain('"ok":true');
    expect(await latestBodyOf(page._id.toString())).toBe('own body');
  });

  it('rejects a revision that belongs to a page the user cannot view and copies nothing', async () => {
    const victim = await findOrCreateUser('tagUpdateVictim');
    const attacker = await findOrCreateUser('tagUpdateAttacker');
    const secretPage = await createPage(
      '/tag-update-secret',
      'TOP SECRET BODY',
      victim,
      { grant: PageGrant.GRANT_OWNER },
    );
    const attackerPage = await createPage(
      '/tag-update-attacker',
      'attacker body',
      attacker,
    );
    expect(await Page.isAccessiblePageByViewer(secretPage._id, attacker)).toBe(
      false,
    );

    const response = await callUpdate(attacker, {
      pageId: attackerPage._id.toString(),
      tags: [],
      revisionId: (await latestRevisionOf(secretPage._id.toString()))?.id,
    });

    expect(response).not.toContain('TOP SECRET BODY');
    expect(await latestBodyOf(attackerPage._id.toString())).toBe(
      'attacker body',
    );
  });

  describe('on /user itself while security:disableUserPages is toggled', () => {
    const USERS_TOP_BODY = 'USERS-TOP-BODY';
    let owner: HydratedDocument<IUserHasId>;
    let usersTopId: string;
    let usersTopCreatedHere = false;
    // The raw document, so afterAll restores it as it was, absent fields included.
    let usersTopOriginal: WithId<Document> | null = null;
    let usersTopOriginalTags: string[] = [];
    let secretPageId: string;

    // The error names nothing page-specific, so whole answers can be compared.
    const updateTagsOf = async (pageId: string, tags: string[]) =>
      callUpdate(owner, {
        pageId,
        tags,
        revisionId: (await latestRevisionOf(pageId))?.id,
      });

    const setUserPagesDisabled = (value: boolean) =>
      configManager.updateConfigs({ 'security:disableUserPages': value });

    beforeAll(async () => {
      owner = await findOrCreateUser('tagUpdateUsersTopOwner');
      const secretOwner = await findOrCreateUser(
        'tagUpdateUsersTopSecretOwner',
      );
      secretPageId = (
        await createPage(
          '/tag-update-users-top-secret',
          'secret',
          secretOwner,
          {
            grant: PageGrant.GRANT_OWNER,
          },
        )
      )._id.toString();

      // `/user` may already exist in this worker's database, often as an
      // empty parent another file left behind. Reuse it, made public and
      // non-empty until afterAll.
      usersTopOriginal = await Page.collection.findOne({ path: '/user' });
      if (usersTopOriginal != null) {
        usersTopId = usersTopOriginal._id.toString();
        usersTopOriginalTags =
          await prisma.pagetagrelations.listTagNamesByPage(usersTopId);
      } else {
        usersTopId = (
          await Page.create({
            path: '/user',
            grant: PageGrant.GRANT_PUBLIC,
            creator: owner._id,
            lastUpdateUser: owner._id,
          })
        )._id.toString();
        usersTopCreatedHere = true;
      }
      const revision = await prisma.revisions.create({
        data: {
          pageId: usersTopId,
          body: USERS_TOP_BODY,
          format: 'markdown',
          authorId: owner._id.toString(),
        },
      });
      await Page.updateOne(
        { _id: usersTopId },
        {
          $set: {
            isEmpty: false,
            grant: PageGrant.GRANT_PUBLIC,
            revision: revision.id,
          },
        },
      );
    });

    afterEach(async () => {
      await configManager.updateConfigs(
        { 'security:disableUserPages': undefined },
        { removeIfUndefined: true },
      );
    });

    afterAll(async () => {
      await prisma.pagetagrelations.updatePageTags(
        usersTopId,
        usersTopOriginalTags,
      );
      await prisma.revisions.deleteMany({
        where: { pageId: usersTopId, body: USERS_TOP_BODY },
      });
      if (usersTopCreatedHere) {
        await Page.deleteOne({ _id: usersTopId });
      } else if (usersTopOriginal != null) {
        await Page.collection.replaceOne(
          { _id: usersTopOriginal._id },
          usersTopOriginal,
        );
      }
    });

    it('answers its tag update exactly as for a page the user cannot view, and keeps its tags, while the setting is on', async () => {
      await setUserPagesDisabled(true);
      const tagsBefore =
        await prisma.pagetagrelations.listTagNamesByPage(usersTopId);

      const usersTopResponse = await updateTagsOf(usersTopId, ['hidden-tag']);
      const secretResponse = await updateTagsOf(secretPageId, ['hidden-tag']);

      expect(secretResponse).toContain('"ok":false');
      expect(usersTopResponse).toBe(secretResponse);
      expect(
        await prisma.pagetagrelations.listTagNamesByPage(usersTopId),
      ).toEqual(tagsBefore);
    });

    it('updates its tags again once the setting is turned back off', async () => {
      await setUserPagesDisabled(true);
      await setUserPagesDisabled(false);

      const response = await updateTagsOf(usersTopId, ['users-top-tag']);

      expect(response).toContain('"ok":true');
      expect(
        await prisma.pagetagrelations.listTagNamesByPage(usersTopId),
      ).toEqual(['users-top-tag']);
    });
  });
});
