/**
 * A page whose grant change takes it out of the public namespace while a
 * rename has stopped must disappear from a public-only clone.
 *
 * The grant change goes through the same 'update' subscriber the app wires
 * (createVaultPageUpdateHandler); PageService's rename batches are replayed
 * as in rename-resume.integ.ts, so the real vault-manager applies the result.
 */

import type mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import PageOperation from '~/server/models/page-operation';

import { getVaultE2eHandle } from '../../../../test/setup/vault-e2e';
import type { VaultDispatcher } from '../server/services/vault-dispatcher';
import {
  changeGrantToOnlyMe,
  createRenameRecord,
  finishRename,
  markStopped,
  memberFilesOf,
  memberTree,
  moveBatch,
  movedTo,
  type Rename,
  readPages,
  runDriftSweep,
  type SeededPage,
  seedPublicPages,
  waitForInstructionsDrained,
} from './vault-e2e-helpers';

const file = (path: string): string => `${path.slice(1)}.md`;

let dispatcher: VaultDispatcher;
beforeAll(() => {
  dispatcher = getVaultE2eHandle().dispatcher;
});

describe('a grant change on a page a stopped rename left at its old path', () => {
  const ROOT = '/vault-e2e-acl-stopped';
  const rename: Rename = { fromPath: `${ROOT}/from`, toPath: `${ROOT}/to` };
  let moved: SeededPage; // moved by the batch before the stop
  let left: SeededPage; // still at its old path in the DB
  let renameId: mongoose.Types.ObjectId;

  beforeAll(async () => {
    [moved, left] = await seedPublicPages(dispatcher, [
      `${rename.fromPath}/moved`,
      `${rename.fromPath}/left`,
    ]);
    renameId = await createRenameRecord(rename);
    await moveBatch(dispatcher, await readPages([moved]), {
      scope: 'subtree',
      oldPagePathPrefix: rename.fromPath,
      newPagePathPrefix: rename.toPath,
      operation: {},
    });
    await waitForInstructionsDrained(30_000);
    await markStopped(renameId);

    // Precondition: the public folder moved while `left` stays at the old path in the DB.
    expect(await memberTree(ROOT)).toEqual({
      [file(movedTo(rename, moved.path))]: moved.body,
      [file(movedTo(rename, left.path))]: left.body,
    });
  });

  afterAll(async () => {
    await PageOperation.deleteMany({ fromPath: rename.fromPath });
  });

  it('removes the page from the public clone', async () => {
    await changeGrantToOnlyMe(dispatcher, left, left.path);
    await waitForInstructionsDrained(30_000);

    expect(await memberFilesOf(ROOT, left)).toEqual([]);
  });

  it('control: removes a page whose DB path already moved', async () => {
    await changeGrantToOnlyMe(dispatcher, moved, movedTo(rename, moved.path));
    await waitForInstructionsDrained(30_000);

    expect(await memberFilesOf(ROOT, moved)).toEqual([]);
  });

  it('leaves no copy in the public clone after the resume and a drift sweep', async () => {
    // The resume: PageService extends the record, then moves the pages left
    // behind; it holds no page here, so it emits no renameFinished.
    await PageOperation.extendExpiryDate(renameId);
    await moveBatch(dispatcher, await readPages([left]), {
      scope: 'resumed-subtree',
      oldPagePathPrefix: rename.fromPath,
      newPagePathPrefix: rename.toPath,
      operation: {},
    });
    await finishRename(dispatcher, renameId, rename);
    await waitForInstructionsDrained(30_000);
    const afterResume = await memberFilesOf(ROOT, left);

    await runDriftSweep();
    const afterDriftSweep = await memberFilesOf(ROOT, left);

    expect({ afterResume, afterDriftSweep }).toEqual({
      afterResume: [],
      afterDriftSweep: [],
    });
  });
});
