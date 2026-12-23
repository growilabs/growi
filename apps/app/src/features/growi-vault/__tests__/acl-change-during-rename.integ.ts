/**
 * A rename's own writes go only to the namespaces a page belongs to when they
 * are written, so a grant narrowed while a batch was being moved never puts
 * the page back into the namespace it left.
 *
 * PageService reads a batch, updates it in the DB, then announces the pages
 * it read. The grant change goes through the same 'update' subscriber the app
 * wires (createVaultPageUpdateHandler), and the real vault-manager applies
 * the result.
 */

import { PageGrant } from '@growi/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { PageUpdateManyEventExtras } from '~/server/events/page';
import PageOperation from '~/server/models/page-operation';

import { getVaultE2eHandle } from '../../../../test/setup/vault-e2e';
import type { VaultDispatcher } from '../server/services/vault-dispatcher';
import { vaultNamespaceMapper } from '../server/services/vault-namespace-mapper';
import {
  announceMovedBatch,
  changeGrantToOnlyMe,
  createRenameRecord,
  db,
  finishRename,
  markStopped,
  memberFilesOf,
  moveBatch,
  movedTo,
  movePagesInDb,
  type Rename,
  readPages,
  runDriftSweep,
  type SeededPage,
  seedPublicPages,
  waitForInstructionsDrained,
  waitUntilApplied,
} from './vault-e2e-helpers';

let dispatcher: VaultDispatcher;
beforeAll(() => {
  dispatcher = getVaultE2eHandle().dispatcher;
});

const PUBLIC_NAMESPACE = vaultNamespaceMapper.computePageNamespaces({
  grant: PageGrant.GRANT_PUBLIC,
  grantedGroups: [],
  grantedUsers: [],
}).current[0];

/** The public namespace's instructions for the page issued since `since`. */
const publicInstructionsFor = async (page: SeededPage, since: Date) =>
  (
    await db()
      .collection('vault_instructions')
      .find({
        issuedAt: { $gte: since },
        'payload.namespace': PUBLIC_NAMESPACE,
        $or: [
          { 'payload.pageId': page._id.toString() },
          { 'payload.entries.pageId': page._id.toString() },
        ],
      })
      .sort({ issuedAt: 1, _id: 1 })
      .toArray()
  ).map(({ op, payload }) => ({
    op,
    pagePath:
      payload.pagePath ??
      payload.entries?.find(
        (e: { pageId: string }) => e.pageId === page._id.toString(),
      )?.pagePath,
  }));

const writesToPublicSince = async (page: SeededPage, since: Date) =>
  (await publicInstructionsFor(page, since)).filter(
    ({ op }) => op !== 'remove',
  );

describe.each([
  {
    name: 'to a sibling path (folder move + rewrite)',
    root: '/vault-e2e-acl-resume-sibling',
    rename: {
      fromPath: '/vault-e2e-acl-resume-sibling/from',
      toPath: '/vault-e2e-acl-resume-sibling/to',
    },
  },
  {
    name: 'under its own path (page-by-page move)',
    root: '/vault-e2e-acl-resume-nested',
    rename: {
      fromPath: '/vault-e2e-acl-resume-nested/from',
      toPath: '/vault-e2e-acl-resume-nested/from/sub',
    },
  },
])('a grant narrowed after a resumed rename $name read the batch, before it moved it', ({
  root,
  rename,
}) => {
  let page: SeededPage;
  let grantChangedAt: Date;
  let heldPageIds: string[];

  beforeAll(async () => {
    [page] = await seedPublicPages(dispatcher, [`${rename.fromPath}/page`]);
    const renameId = await createRenameRecord(rename);
    await markStopped(renameId);

    // The resume extends the record, then its cursor reads the batch.
    await PageOperation.extendExpiryDate(renameId);
    const readBeforeTheGrantChange = await readPages([page]);

    // The grant change is saved and handled before the batch is written.
    grantChangedAt = new Date();
    await changeGrantToOnlyMe(dispatcher, page, page.path);
    const afterGrantChange = await publicInstructionsFor(page, grantChangedAt);

    // Precondition: the rename held the page and removed it at both paths.
    const record = await PageOperation.findById(renameId).lean();
    expect(record?.changedPageIds?.map(String)).toEqual([page._id.toString()]);
    expect(afterGrantChange).toEqual(
      expect.arrayContaining([
        { op: 'remove', pagePath: page.path },
        { op: 'remove', pagePath: movedTo(rename, page.path) },
      ]),
    );
    expect(afterGrantChange).toHaveLength(2);

    await moveBatch(dispatcher, readBeforeTheGrantChange, {
      scope: 'resumed-subtree',
      oldPagePathPrefix: rename.fromPath,
      newPagePathPrefix: rename.toPath,
      operation: {},
    });
    heldPageIds = await finishRename(dispatcher, renameId, rename);
    await waitUntilApplied({
      op: 'upsert',
      'payload.pageId': page._id.toString(),
      issuedAt: { $gte: grantChangedAt },
    });
  });

  afterAll(async () => {
    await PageOperation.deleteMany({ fromPath: rename.fromPath });
  });

  it('writes nothing to the public namespace after removing the page', async () => {
    expect(heldPageIds).toEqual([page._id.toString()]);

    expect(await writesToPublicSince(page, grantChangedAt)).toEqual([]);
  });

  it('leaves no copy in the public clone, even after a drift sweep', async () => {
    const afterResume = await memberFilesOf(root, page);

    await runDriftSweep();
    const afterDriftSweep = await memberFilesOf(root, page);

    expect({ afterResume, afterDriftSweep }).toEqual({
      afterResume: [],
      afterDriftSweep: [],
    });
  });
});

describe('a grant narrowed during a v4 rename, after it read the page, before it moved it', () => {
  const ROOT = '/vault-e2e-acl-v4';
  const rename: Rename = { fromPath: `${ROOT}/from`, toPath: `${ROOT}/to` };
  let page: SeededPage;
  let grantChangedAt: Date;

  beforeAll(async () => {
    [page] = await seedPublicPages(dispatcher, [`${rename.fromPath}/page`]);
    // A v4 rename keeps no record, so nothing holds the page.
    const readBeforeTheGrantChange = await readPages([page]);

    grantChangedAt = new Date();
    await changeGrantToOnlyMe(dispatcher, page, page.path);
    // Precondition: the page was removed from public at its DB path.
    expect(await publicInstructionsFor(page, grantChangedAt)).toEqual([
      { op: 'remove', pagePath: page.path },
    ]);

    await moveBatch(dispatcher, readBeforeTheGrantChange, {
      scope: 'listed-pages',
      oldPagePathPrefix: rename.fromPath,
      newPagePathPrefix: rename.toPath,
    });
    await waitForInstructionsDrained(30_000);
  });

  it('writes nothing to the public namespace after removing the page', async () => {
    expect(await writesToPublicSince(page, grantChangedAt)).toEqual([]);
  });

  it('leaves no copy in the public clone', async () => {
    expect(await memberFilesOf(ROOT, page)).toEqual([]);
  });
});

describe('a grant narrowed during a v4 rename, after it moved the page, before the Vault handled the move', () => {
  const ROOT = '/vault-e2e-acl-v4-moved';
  const rename: Rename = { fromPath: `${ROOT}/from`, toPath: `${ROOT}/to` };
  let page: SeededPage;
  let grantChangedAt: Date;

  beforeAll(async () => {
    [page] = await seedPublicPages(dispatcher, [`${rename.fromPath}/page`]);
    const extras: PageUpdateManyEventExtras = {
      scope: 'listed-pages',
      oldPagePathPrefix: rename.fromPath,
      newPagePathPrefix: rename.toPath,
    };
    const readBeforeTheMove = await readPages([page]);
    await movePagesInDb(readBeforeTheMove, extras);

    grantChangedAt = new Date();
    await changeGrantToOnlyMe(dispatcher, page, movedTo(rename, page.path));
    // Precondition: the grant change removed the page from public only at
    // its new path, where the Vault has no file yet.
    expect(await publicInstructionsFor(page, grantChangedAt)).toEqual([
      { op: 'remove', pagePath: movedTo(rename, page.path) },
    ]);

    await announceMovedBatch(dispatcher, readBeforeTheMove, extras);
    await waitForInstructionsDrained(30_000);
  });

  it('writes nothing to the public namespace after removing the page', async () => {
    expect(await writesToPublicSince(page, grantChangedAt)).toEqual([]);
  });

  it('leaves no copy in the public clone, at the old path or the new one', async () => {
    expect(await memberFilesOf(ROOT, page)).toEqual([]);
  });
});
