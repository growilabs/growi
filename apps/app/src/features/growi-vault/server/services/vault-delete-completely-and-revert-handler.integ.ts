import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import mongoose, { type HydratedDocument, Types } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import { PageActionStage, PageActionType } from '~/interfaces/page-operation';
import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import PageOperation from '~/server/models/page-operation';
import { deletePageCompletelyBySystem } from '~/server/service/page/delete-page-completely-by-system';
import { prisma } from '~/utils/prisma';

import { VaultInstruction } from '../models/vault-instruction';
import {
  subscribeToDeleteCompletely,
  subscribeToRevert,
} from './vault-delete-completely-and-revert-handler';
import { COALESCE_WINDOW_MS, createVaultDispatcher } from './vault-dispatcher';
import { vaultNamespaceMapper } from './vault-namespace-mapper';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const BASE = `/vault-delete-completely-and-revert-integ-${WORKER_ID}`;
const USERNAME = `vault-delete-completely-and-revert-integ-${WORKER_ID}`;
const TEST_IP = '10.0.0.78';
const ACTIVITY_PARAMETERS = {
  ip: TEST_IP,
  endpoint: '/_api/v3/pages/vault-delete-completely-and-revert-integ',
};

describe('Vault instructions written for a complete deletion and a revert from the trash', () => {
  let crowi: Crowi;
  let Page: PageModel;
  let user: HydratedDocument<IUserHasId>;
  let isV5CompatibleBefore: boolean;
  // The root page is shared with every other file using this database, and
  // deleting the pages created under it lowers its descendantCount.
  let rootDescendantCount: number | undefined;
  const unsubscribes: Array<() => void> = [];

  const createPublicLeafPage = async (
    name: string,
  ): Promise<HydratedDocument<PageDocument>> => {
    const root = await Page.findOne({ path: '/' });
    return Page.create({
      path: `${BASE}-${name}`,
      parent: root?._id,
      grant: PageGrant.GRANT_PUBLIC,
      creator: user._id,
      lastUpdateUser: user._id,
      revision: new Types.ObjectId(),
    });
  };

  const instructionsOf = (page: PageDocument, op: string) =>
    VaultInstruction.find({ op, 'payload.pageId': String(page._id) }).lean();

  beforeAll(async () => {
    crowi = await getInstance();
    isV5CompatibleBefore = crowi.configManager.getConfig('app:isV5Compatible');
    await crowi.configManager.updateConfig('app:isV5Compatible', true);
    Page = mongoose.model<PageDocument, PageModel>('Page');

    if ((await Page.findOne({ path: '/' })) == null) {
      await Page.create({ path: '/', grant: PageGrant.GRANT_PUBLIC });
    }
    rootDescendantCount = (await Page.findOne({ path: '/' }))?.descendantCount;
    user = await crowi.models.User.create({
      name: USERNAME,
      username: USERNAME,
      email: `${USERNAME}@example.com`,
    });

    const dispatcher = createVaultDispatcher(vaultNamespaceMapper);
    unsubscribes.push(
      subscribeToDeleteCompletely(crowi.events.page, dispatcher),
      subscribeToRevert(crowi.events.page, dispatcher),
    );
  });

  afterAll(async () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
    const pages = await Page.find({
      path: { $regex: `^(/trash)?${BASE}-` },
    });
    const pageIds = pages.map((page) => String(page._id));
    await VaultInstruction.deleteMany({
      'payload.pagePath': { $regex: `^(/trash)?${BASE}-` },
    });
    await Page.deleteMany({ _id: { $in: pageIds } });
    await PageOperation.deleteMany({ fromPath: { $regex: `^${BASE}-` } });
    if (rootDescendantCount != null) {
      await Page.updateOne(
        { path: '/' },
        { $set: { descendantCount: rootDescendantCount } },
      );
    }
    await prisma.pageredirects.deleteMany({
      where: { fromPath: { startsWith: BASE } },
    });
    await prisma.activities.deleteMany({ where: { ip: TEST_IP } });
    await crowi.models.User.deleteOne({ _id: user._id });
    await crowi.configManager.updateConfig(
      'app:isV5Compatible',
      isV5CompatibleBefore,
    );
  });

  it('removes a public page deleted completely without the trash from the public namespace', async () => {
    const page = await createPublicLeafPage('deleted');

    await crowi.pageService.deleteCompletely(
      page,
      user,
      {},
      false,
      false,
      ACTIVITY_PARAMETERS,
    );

    await vi.waitFor(async () => {
      const removes = await instructionsOf(page, 'remove');
      expect(removes.map((doc) => doc.payload)).toEqual([
        expect.objectContaining({
          namespace: 'public',
          pageId: String(page._id),
          pagePath: page.path,
        }),
      ]);
    });
  });

  it('removes a page deleted by the system under a rename that has not finished at both of its paths', async () => {
    // The rename has moved the folder in the Vault but not yet this page in the DB.
    await PageOperation.create({
      actionType: PageActionType.Rename,
      actionStage: PageActionStage.Sub,
      fromPath: `${BASE}-renamed`,
      toPath: `${BASE}-renamed-to`,
      page: { _id: new Types.ObjectId(), path: `${BASE}-renamed` },
      user: { _id: user._id },
      unprocessableExpiryDate: new Date(Date.now() + 10 * 1000),
    });
    const page = await createPublicLeafPage('renamed/expired-wip');

    await deletePageCompletelyBySystem(page, crowi.pageService);

    await vi.waitFor(async () => {
      const removes = await instructionsOf(page, 'remove');
      expect(removes.map((doc) => doc.payload.pagePath).sort()).toEqual([
        `${BASE}-renamed-to/expired-wip`,
        `${BASE}-renamed/expired-wip`,
      ]);
    });
  });

  it('writes a public page put back from the trash to the public namespace at its restored path', async () => {
    const page = await createPublicLeafPage('reverted');
    const trashed = await crowi.pageService.deletePage(
      page,
      user,
      {},
      false,
      ACTIVITY_PARAMETERS,
    );

    await crowi.pageService.revertDeletedPage(
      trashed,
      user,
      {},
      false,
      ACTIVITY_PARAMETERS,
    );

    await vi.waitFor(
      async () => {
        const upserts = await instructionsOf(page, 'upsert');
        expect(upserts.map((doc) => doc.payload)).toEqual([
          expect.objectContaining({
            namespace: 'public',
            pageId: String(page._id),
            pagePath: page.path,
            revisionId: String(page.revision),
          }),
        ]);
      },
      { timeout: COALESCE_WINDOW_MS + 1000 },
    );
  });
});
