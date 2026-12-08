import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import mongoose, { type HydratedDocument, Types } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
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
