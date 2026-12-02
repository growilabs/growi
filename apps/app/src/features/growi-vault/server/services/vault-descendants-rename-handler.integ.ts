import assert from 'node:assert';
import { type IUser, PageGrant } from '@growi/core';
import mongoose, { type HydratedDocument, type Model } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import { PageActionStage, PageActionType } from '~/interfaces/page-operation';
import type Crowi from '~/server/crowi';
import type { PageModel } from '~/server/models/page';
import type { PageOperationModel } from '~/server/models/page-operation';

import { VaultInstruction } from '../models/vault-instruction';
import { subscribeToDescendantsRename } from './vault-descendants-rename-handler';
import {
  createVaultDispatcher,
  type VaultDispatcher,
} from './vault-dispatcher';
import { vaultNamespaceMapper } from './vault-namespace-mapper';

const OLD_PATH = '/vault-descendants-rename-seam/before';
const NEW_PATH = '/vault-descendants-rename-seam/after';
const USERNAME = 'vault-descendants-rename-seam-user';

// Fills one batch (BULK_REINDEX_SIZE) so the two pages added after it land in a later batch.
const PUBLIC_CHILDREN_FILLING_ONE_BATCH = 100;

describe('PageService descendant rename → vault_instructions', () => {
  let crowi: Crowi;
  let Page: PageModel;
  let PageOperation: PageOperationModel;
  let User: Model<IUser>;
  let user: HydratedDocument<IUser>;
  let unsubscribe: () => void;
  let dispatcher: VaultDispatcher;

  const renamePrefixInstructions = (newPrefix: string) =>
    VaultInstruction.find({
      op: 'rename-prefix',
      'payload.newPrefix': newPrefix,
    }).lean();

  // The subscriber writes without being awaited by PageService, so the test
  // collects the writes it started to know when all of them have finished.
  const startedWrites: Promise<void>[] = [];
  const allWritesFinished = async (): Promise<void> => {
    await Promise.allSettled(startedWrites.splice(0));
  };

  const renameDescendants = (
    target: { _id: unknown; path: string },
    newPath: string,
  ): Promise<void> =>
    // biome-ignore lint/suspicious/noExplicitAny: renameDescendantsWithStream is private
    (crowi.pageService as any).renameDescendantsWithStream(
      target,
      newPath,
      user,
      {},
      new Set(),
    );

  beforeAll(async () => {
    crowi = await getInstance();
    Page = mongoose.model('Page') as PageModel;
    PageOperation = mongoose.model('PageOperation') as PageOperationModel;
    User = mongoose.model('User');

    user = await User.create({
      name: USERNAME,
      username: USERNAME,
      email: `${USERNAME}@example.com`,
    });

    dispatcher = createVaultDispatcher(vaultNamespaceMapper);
    const trackedDispatcher: Pick<
      VaultDispatcher,
      'onPageRenamed' | 'onBulkOperation' | 'onRenameSettled'
    > = {
      onPageRenamed: (event) => dispatcher.onPageRenamed(event),
      onRenameSettled: (operation) => dispatcher.onRenameSettled(operation),
      onBulkOperation: (event) => {
        const write = dispatcher.onBulkOperation(event);
        startedWrites.push(write);
        return write;
      },
    };
    unsubscribe = subscribeToDescendantsRename(
      crowi.events.page,
      trackedDispatcher,
      vaultNamespaceMapper,
    );
  });

  afterAll(async () => {
    unsubscribe();
    await Page.deleteMany({ path: /^\/vault-descendants-rename-seam(\/|$)/ });
    await VaultInstruction.deleteMany({
      $or: [
        { 'payload.newPrefix': /^\/vault-descendants-rename-seam\// },
        { 'payload.pagePath': /^\/vault-descendants-rename-seam\// },
      ],
    });
    await User.deleteOne({ _id: user._id });
  });

  it('writes one rename-prefix per namespace, with plain page paths, for descendants spanning several batches', async () => {
    const target = await Page.create({
      path: OLD_PATH,
      parent: new mongoose.Types.ObjectId(),
      grant: PageGrant.GRANT_PUBLIC,
      creator: user,
      lastUpdateUser: user,
    });
    const child = (name: string, grant: PageGrant) => ({
      path: `${OLD_PATH}/${name}`,
      parent: target._id,
      grant,
      grantedUsers: grant === PageGrant.GRANT_OWNER ? [user._id] : [],
      creator: user,
      lastUpdateUser: user,
    });
    await Page.insertMany([
      ...Array.from({ length: PUBLIC_CHILDREN_FILLING_ONE_BATCH }, (_, i) =>
        child(`public${i}`, PageGrant.GRANT_PUBLIC),
      ),
      child('only-me', PageGrant.GRANT_OWNER),
      child('public-last', PageGrant.GRANT_PUBLIC),
    ]);

    await renameDescendants(target, NEW_PATH);

    const onlyMeNamespace = `user-${user._id.toString()}-only-me`;
    await allWritesFinished();

    const instructions = await renamePrefixInstructions(NEW_PATH);
    expect(
      instructions.map((instruction) => instruction.payload.namespace).sort(),
    ).toEqual(['public', onlyMeNamespace].sort());
    for (const instruction of instructions) {
      expect(instruction.payload.oldPrefix).toBe(OLD_PATH);
      expect(instruction.payload.newPrefix).toBe(NEW_PATH);
    }

    assert((await Page.exists({ path: `${NEW_PATH}/only-me` })) != null);
  });

  it('moves the descendants to the same literal path in the page tree and in the rename-prefix when the new path has $ sequences', async () => {
    const src = '/vault-descendants-rename-seam/dollar';
    const dst = '/vault-descendants-rename-seam/n$&y$$z';
    const target = await Page.create({
      path: src,
      parent: new mongoose.Types.ObjectId(),
      grant: PageGrant.GRANT_PUBLIC,
      creator: user,
      lastUpdateUser: user,
    });
    await Page.create({
      path: `${src}/child`,
      parent: target._id,
      grant: PageGrant.GRANT_PUBLIC,
      creator: user,
      lastUpdateUser: user,
    });

    await renameDescendants(target, dst);
    await allWritesFinished();

    const [instruction] = await renamePrefixInstructions(dst);
    expect(instruction.payload.newPrefix).toBe(dst);
    const moved = await Page.find({
      path: /^\/vault-descendants-rename-seam\/n/,
    }).lean();
    expect(moved.map((p) => p.path)).toEqual([`${dst}/child`]);
  });

  it('moves only the descendants left behind, one by one, when a rename to under the page is resumed', async () => {
    const from = '/vault-descendants-rename-seam/resume';
    const to = `${from}/b`;
    // the resumed operation updates the counts of the real ancestors
    const parent = await Page.create({
      path: '/vault-descendants-rename-seam',
      parent: null,
      isEmpty: true,
    });
    const target = await Page.create({
      path: to,
      parent: parent._id,
      grant: PageGrant.GRANT_PUBLIC,
      creator: user,
      lastUpdateUser: user,
    });
    const child = (path: string, isEmpty = false) =>
      Page.create({
        path,
        parent: target._id,
        grant: PageGrant.GRANT_PUBLIC,
        creator: user,
        lastUpdateUser: user,
        isEmpty,
        revision: isEmpty ? undefined : new mongoose.Types.ObjectId(),
      });
    const moved = await child(`${to}/moved`);
    const pending = await child(`${from}/pending`);
    // an empty page that was at the destination path before the rename
    const emptyAtDestination = await child(to, true);
    const pageOp = await PageOperation.create({
      actionType: PageActionType.Rename,
      actionStage: PageActionStage.Sub,
      fromPath: from,
      toPath: to,
      page: { ...target.toObject(), path: from },
      user: { _id: user._id },
      options: {},
      unprocessableExpiryDate: null,
    });

    await crowi.pageService.resumeRenameSubOperation(target, pageOp);

    const instructionsFor = (pageId: unknown) =>
      VaultInstruction.find({ 'payload.pageId': String(pageId) }).lean();
    await vi.waitFor(
      async () => {
        expect(await instructionsFor(pending._id)).toHaveLength(2);
        expect(await PageOperation.exists({ _id: pageOp._id })).toBeNull();
      },
      { timeout: 5000, interval: 50 },
    );
    // Give an instruction for another page, if one were written, the time to arrive.
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(
      (await instructionsFor(pending._id))
        .map(({ op, payload }) => [op, payload.pagePath])
        .sort(),
    ).toEqual([
      ['remove', `${from}/pending`],
      ['upsert', `${to}/pending`],
    ]);
    expect(await instructionsFor(moved._id)).toEqual([]);
    expect(await instructionsFor(emptyAtDestination._id)).toEqual([]);
    expect(
      await VaultInstruction.exists({ op: 'remove', 'payload.pagePath': to }),
    ).toBeNull();
    expect(await renamePrefixInstructions(to)).toEqual([]);
  });

  it('writes the rename-prefix again when the same subtree is renamed back', async () => {
    const there = '/vault-descendants-rename-seam/there';
    const back = '/vault-descendants-rename-seam/back';
    const target = await Page.create({
      path: there,
      parent: new mongoose.Types.ObjectId(),
      grant: PageGrant.GRANT_PUBLIC,
      creator: user,
      lastUpdateUser: user,
    });
    await Page.create({
      path: `${there}/child`,
      parent: target._id,
      grant: PageGrant.GRANT_PUBLIC,
      creator: user,
      lastUpdateUser: user,
    });

    await renameDescendants(target, back);
    await renameDescendants({ _id: target._id, path: back }, there);
    await allWritesFinished();

    expect(await renamePrefixInstructions(back)).toHaveLength(1);
    const instructions = await renamePrefixInstructions(there);
    expect(instructions).toHaveLength(1);
    expect(instructions[0].payload).toMatchObject({
      namespace: 'public',
      oldPrefix: back,
      newPrefix: there,
    });
  });
  it('writes an edit of a descendant the rename has not reached yet to the new path, and an edit after the rename to the path as edited', async () => {
    const from = '/vault-descendants-rename-seam/editing';
    const to = '/vault-descendants-rename-seam/edited';
    const target = await Page.create({
      path: from,
      parent: new mongoose.Types.ObjectId(),
      grant: PageGrant.GRANT_PUBLIC,
      creator: user,
      lastUpdateUser: user,
    });
    const child = (name: string) => ({
      path: `${from}/${name}`,
      parent: target._id,
      grant: PageGrant.GRANT_PUBLIC,
      creator: user,
      lastUpdateUser: user,
    });
    await Page.insertMany(
      Array.from({ length: PUBLIC_CHILDREN_FILLING_ONE_BATCH }, (_, i) =>
        child(`filler${i}`),
      ),
    );
    const notReachedYet = await Page.create(child('not-reached-yet'));

    const editNotReachedYetOnce = () => {
      crowi.events.page.off('updateMany', editNotReachedYetOnce);
      startedWrites.push(
        dispatcher.onPageChanged({
          type: 'update',
          page: notReachedYet,
          revisionId: new mongoose.Types.ObjectId().toString(),
        }),
      );
    };
    crowi.events.page.on('updateMany', editNotReachedYetOnce);
    await renameDescendants(target, to);

    const createdAfterwards = await Page.create(child('created-afterwards'));
    await dispatcher.onPageChanged({
      type: 'create',
      page: createdAfterwards,
      revisionId: new mongoose.Types.ObjectId().toString(),
    });
    await allWritesFinished();

    const upsertPathOf = async (pageId: unknown) => {
      let path: string | undefined;
      await vi.waitFor(
        async () => {
          const upsert = await VaultInstruction.findOne({
            op: 'upsert',
            'payload.pageId': String(pageId),
          }).lean();
          assert(upsert != null);
          path = upsert.payload.pagePath;
        },
        { timeout: 5000, interval: 50 },
      );
      return path;
    };
    expect(await upsertPathOf(notReachedYet._id)).toBe(`${to}/not-reached-yet`);
    expect(await upsertPathOf(createdAfterwards._id)).toBe(
      `${from}/created-afterwards`,
    );
  });
});
