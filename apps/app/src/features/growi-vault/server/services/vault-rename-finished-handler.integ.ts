import assert from 'node:assert';
import type { IUser } from '@growi/core';
import mongoose, { type HydratedDocument, type Model } from 'mongoose';
import { vi } from 'vitest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import type { PageOperationModel } from '~/server/models/page-operation';
import { prisma } from '~/utils/prisma';

import { VaultInstruction } from '../models/vault-instruction';
import { subscribeToDescendantsRename } from './vault-descendants-rename-handler';
import {
  COALESCE_WINDOW_MS,
  createVaultDispatcher,
  type VaultDispatcher,
} from './vault-dispatcher';
import { vaultNamespaceMapper } from './vault-namespace-mapper';
import { subscribeToRenameFinished } from './vault-rename-finished-handler';

const BASE = '/vault-rename-finished-handler';
const USERNAME = 'vault-rename-finished-handler-user';

// Fills the first batch (BULK_REINDEX_SIZE) so a page created after it is
// still at its old path while the first batch has already moved.
const CHILDREN_FILLING_ONE_BATCH = 100;

describe('Vault writes of pages edited during a running rename', () => {
  let crowi: Crowi;
  let Page: PageModel;
  let PageOperation: PageOperationModel;
  let User: Model<IUser>;
  let user: HydratedDocument<IUser>;
  let dispatcher: VaultDispatcher;
  const unsubscribes: Array<() => void> = [];

  const createPage = (path: string, parent: unknown): Promise<PageDocument> =>
    Page.create({
      path,
      parent,
      grant: Page.GRANT_PUBLIC,
      creator: user,
      lastUpdateUser: user,
      revision: new mongoose.Types.ObjectId(),
    });

  const upsertsOf = (pageId: unknown) =>
    VaultInstruction.find({
      op: 'upsert',
      'payload.pageId': String(pageId),
    }).lean();

  // Saves a new revision and announces the update with the document read
  // before the edit, as a save request that started earlier would.
  const edit = async (page: PageDocument): Promise<string> => {
    const { _id, path, grant, grantedGroups, grantedUsers } = page;
    assert(_id != null);
    const revision = new mongoose.Types.ObjectId();
    await Page.updateOne({ _id }, { revision });
    await dispatcher.onPageChanged({
      type: 'update',
      page: { _id, path, grant, grantedGroups, grantedUsers },
      revisionId: revision.toString(),
    });
    return revision.toString();
  };

  // Runs renamePage up to the end of its main stage, then the sub stage with
  // `afterFirstBatch` run once the first batch of descendants has moved.
  const renameWithEditsAfterFirstBatch = async (
    page: PageDocument,
    newPath: string,
    afterFirstBatch: () => Promise<void>,
  ): Promise<void> => {
    const stubbedSub = vi
      .spyOn(crowi.pageService, 'renameSubOperation')
      .mockReturnValue(Promise.resolve());
    let args: Parameters<typeof crowi.pageService.renameSubOperation>;
    try {
      await crowi.pageService.renamePage(
        page,
        newPath,
        user,
        {},
        { ip: '::ffff:127.0.0.1', endpoint: '/_api/v3/pages/rename' },
      );
      args = stubbedSub.mock.calls[0];
    } finally {
      stubbedSub.mockRestore();
    }
    assert(args != null);

    // biome-ignore lint/suspicious/noExplicitAny: renameDescendants is private
    const service = crowi.pageService as any;
    const renameBatch = service.renameDescendants.bind(service);
    let batches = 0;
    const spiedBatch = vi
      .spyOn(service, 'renameDescendants')
      .mockImplementation(async (...batchArgs: unknown[]) => {
        await renameBatch(...batchArgs);
        batches++;
        if (batches === 1) {
          await afterFirstBatch();
        }
      });
    try {
      await crowi.pageService.renameSubOperation(...args);
    } finally {
      spiedBatch.mockRestore();
    }
  };

  beforeAll(async () => {
    crowi = await getInstance();
    await crowi.configManager.updateConfig('app:isV5Compatible', true);
    Page = mongoose.model<PageDocument, PageModel>('Page');
    PageOperation = mongoose.model('PageOperation') as PageOperationModel;
    User = mongoose.model('User');

    if ((await Page.findOne({ path: '/' })) == null) {
      await Page.create({ path: '/', grant: Page.GRANT_PUBLIC });
    }
    user = await User.create({
      name: USERNAME,
      username: USERNAME,
      email: `${USERNAME}@example.com`,
    });

    dispatcher = createVaultDispatcher(vaultNamespaceMapper);
    unsubscribes.push(
      subscribeToDescendantsRename(
        crowi.events.page,
        dispatcher,
        vaultNamespaceMapper,
      ),
      subscribeToRenameFinished(crowi.events.page, dispatcher),
    );
  });

  afterAll(async () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
    await Page.deleteMany({ path: new RegExp(`^${BASE}(/|$)`) });
    await PageOperation.deleteMany({ fromPath: new RegExp(`^${BASE}(/|$)`) });
    await prisma.pageredirects.deleteMany({
      where: { fromPath: { startsWith: BASE } },
    });
    await VaultInstruction.deleteMany({
      $or: [
        { 'payload.pagePath': new RegExp(`^${BASE}/`) },
        { 'payload.newPrefix': new RegExp(`^${BASE}/`) },
      ],
    });
    await User.deleteOne({ _id: user._id });
  });

  it('writes the edited descendants once, at the new path, after the rename finishes', async () => {
    const root = await Page.findOne({ path: '/' });
    const base = await createPage(BASE, root?._id);
    const from = `${BASE}/from`;
    const to = `${BASE}/to`;
    const target = await createPage(from, base._id);
    const fillers = await Promise.all(
      Array.from({ length: CHILDREN_FILLING_ONE_BATCH }, (_, i) =>
        createPage(`${from}/filler${String(i).padStart(3, '0')}`, target._id),
      ),
    );
    const notYetMoved = await createPage(`${from}/pending`, target._id);
    const [alreadyMoved, unchanged] = fillers;

    let latestRevisionOfMoved = '';
    let revisionOfNotYetMoved = '';
    await renameWithEditsAfterFirstBatch(target, to, async () => {
      expect((await Page.findById(alreadyMoved._id))?.path).toBe(
        `${to}/filler000`,
      );
      expect((await Page.findById(notYetMoved._id))?.path).toBe(
        `${from}/pending`,
      );

      await edit(alreadyMoved);
      latestRevisionOfMoved = await edit(alreadyMoved);
      revisionOfNotYetMoved = await edit(notYetMoved);

      const record = await PageOperation.findOne({ fromPath: from }).lean();
      expect(
        (record?.changedPageIds ?? []).map((id) => id.toString()).sort(),
      ).toEqual([String(alreadyMoved._id), String(notYetMoved._id)].sort());
    });

    expect(await PageOperation.exists({ fromPath: from })).toBeNull();
    await vi.waitFor(
      async () => {
        expect(await upsertsOf(alreadyMoved._id)).toHaveLength(1);
        expect(await upsertsOf(notYetMoved._id)).toHaveLength(1);
      },
      { timeout: 5000, interval: 100 },
    );
    // Give a second write, if one were made, the time to arrive.
    await new Promise((resolve) =>
      setTimeout(resolve, COALESCE_WINDOW_MS + 300),
    );

    const [movedUpsert] = await upsertsOf(alreadyMoved._id);
    expect(await upsertsOf(alreadyMoved._id)).toHaveLength(1);
    expect(movedUpsert.payload).toMatchObject({
      pagePath: `${to}/filler000`,
      revisionId: latestRevisionOfMoved,
    });
    const [pendingUpsert] = await upsertsOf(notYetMoved._id);
    expect(await upsertsOf(notYetMoved._id)).toHaveLength(1);
    expect(pendingUpsert.payload).toMatchObject({
      pagePath: `${to}/pending`,
      revisionId: revisionOfNotYetMoved,
    });

    expect(
      await VaultInstruction.exists({
        op: 'upsert',
        'payload.pagePath': new RegExp(`^${from}/`),
      }),
    ).toBeNull();
    expect(
      await VaultInstruction.find({
        'payload.pageId': String(unchanged._id),
      }).lean(),
    ).toEqual([]);
    expect(
      await VaultInstruction.find({
        op: 'rename-prefix',
        'payload.newPrefix': to,
      }).lean(),
    ).toHaveLength(1);
  });
});
