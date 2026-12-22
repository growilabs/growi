/**
 * Resuming a stopped v5 rename, applied by the real vault-manager.
 *
 * PageService itself is driven in vault-descendants-rename-handler.integ.ts
 * and rename-gate.integ.ts; here its events are replayed so vault-manager
 * applies the result and the clone can be inspected.
 */

import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { PageGrant } from '@growi/core';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { PageActionStage, PageActionType } from '~/interfaces/page-operation';
import type { PageUpdateManyEventExtras } from '~/server/events/page';
import PageOperation from '~/server/models/page-operation';
import { BULK_REINDEX_SIZE } from '~/server/service/page/consts';

import { getVaultE2eHandle } from '../../../../test/setup/vault-e2e';
import { RENAME_STUCK_GRACE_MS } from '../server/services/rename-gate';
import {
  createVaultDescendantsRenameHandler,
  type RenamedDescendant,
  type VaultDescendantsRenameHandler,
} from '../server/services/vault-descendants-rename-handler';
import { COALESCE_WINDOW_MS } from '../server/services/vault-dispatcher';
import { vaultNamespaceMapper } from '../server/services/vault-namespace-mapper';
import { VAULT_E2E_CONFIG } from './fixture-contract';
import {
  cloneAuthenticated,
  db,
  listFiles,
  waitForInstructionsDrained,
} from './vault-e2e-helpers';

const ROOT = '/vault-e2e-resume';
const FROM = `${ROOT}/from`;
const TO = `${ROOT}/to`;

// One page more than a batch holds, so the resume takes two batches.
const PAGES_LEFT_FOR_THE_RESUME = BULK_REINDEX_SIZE + 1;
const RESUME_BATCHES = Math.ceil(PAGES_LEFT_FOR_THE_RESUME / BULK_REINDEX_SIZE);
// Every page is public.
const NAMESPACES = 1;

type SeededPage = RenamedDescendant & {
  readonly _id: mongoose.Types.ObjectId;
  readonly revision: mongoose.Types.ObjectId;
  readonly body: string;
};

const file = (path: string): string => `${path.slice(1)}.md`;
const movedTo = (path: string): string => `${TO}${path.slice(FROM.length)}`;

describe('resuming a stopped rename to a sibling path', () => {
  const tmpDirs: string[] = [];
  let handleDescendantsRenamed: VaultDescendantsRenameHandler;
  let movedBeforeTheStop: SeededPage;
  let leftForTheResume: SeededPage[];
  let editedBody: string;
  let resumeStartedAt: Date;

  /** Files under ROOT in the clone of a user who can read only public pages. */
  const memberTree = async (): Promise<Record<string, string>> => {
    const dir = await cloneAuthenticated(VAULT_E2E_CONFIG.member.pat);
    tmpDirs.push(dir);
    const files = (await listFiles(dir)).filter((f) =>
      f.startsWith(`${ROOT.slice(1)}/`),
    );
    const bodies = await Promise.all(
      files.map((f) => readFile(join(dir, f), 'utf-8')),
    );
    return Object.fromEntries(files.map((f, i) => [f, bodies[i]]));
  };

  /** Waits until a write the dispatcher buffered is written, then applied. */
  const waitUntilApplied = async (filter: object): Promise<void> => {
    await vi.waitFor(
      async () => {
        expect(
          await db().collection('vault_instructions').countDocuments(filter),
        ).toBeGreaterThan(0);
      },
      // The dispatcher writes a buffered upsert only after COALESCE_WINDOW_MS.
      { timeout: COALESCE_WINDOW_MS + 1000, interval: 100 },
    );
    await waitForInstructionsDrained(30_000);
  };

  const seedPublicPages = async (
    paths: readonly string[],
  ): Promise<SeededPage[]> => {
    const pages = paths.map((path) => ({
      _id: new mongoose.Types.ObjectId(),
      revision: new mongoose.Types.ObjectId(),
      path,
      body: `# ${path}\n`,
      grant: PageGrant.GRANT_PUBLIC,
      grantedGroups: [],
      grantedUsers: [],
    }));
    await db()
      .collection('revisions')
      .insertMany(
        pages.map((p) => ({ _id: p.revision, body: p.body, pageId: p._id })),
      );
    await db()
      .collection('pages')
      .insertMany(
        pages.map(({ body: _body, ...page }) => ({
          ...page,
          status: 'published',
        })),
      );
    const { dispatcher } = getVaultE2eHandle();
    await Promise.all(
      pages.map((page) =>
        dispatcher.onPageChanged({
          type: 'update',
          page,
          revisionId: page.revision.toString(),
        }),
      ),
    );
    await waitUntilApplied({
      'payload.entries.pageId': pages[pages.length - 1]._id.toString(),
    });
    return pages;
  };

  /** The pages as PageService reads them right before moving a batch. */
  const readPages = async (
    pages: readonly SeededPage[],
  ): Promise<RenamedDescendant[]> => {
    const docs = await db()
      .collection('pages')
      .find({ _id: { $in: pages.map((p) => p._id) } })
      .toArray();
    return docs.map((doc) => ({
      _id: doc._id,
      path: doc.path,
      grant: doc.grant,
      grantedGroups: doc.grantedGroups,
      grantedUsers: doc.grantedUsers,
      revision: doc.revision,
    }));
  };

  /** Moves the batch in the DB, then announces it as PageService does. */
  const moveBatch = async (
    pages: readonly SeededPage[],
    rename: PageUpdateManyEventExtras,
  ): Promise<void> => {
    const readBeforeTheMove = await readPages(pages);
    await db()
      .collection('pages')
      .bulkWrite(
        readBeforeTheMove.map((page) => ({
          updateOne: {
            filter: { _id: page._id },
            update: { $set: { path: movedTo(page.path) } },
          },
        })),
      );
    await handleDescendantsRenamed(readBeforeTheMove, rename);
  };

  beforeAll(async () => {
    handleDescendantsRenamed = createVaultDescendantsRenameHandler(
      getVaultE2eHandle().dispatcher,
      vaultNamespaceMapper,
    );
    [movedBeforeTheStop, ...leftForTheResume] = await seedPublicPages([
      `${FROM}/moved`,
      ...Array.from(
        { length: PAGES_LEFT_FOR_THE_RESUME },
        (_, i) => `${FROM}/page-${String(i).padStart(3, '0')}`,
      ),
    ]);

    // The rename moves its first batch, then the server dies.
    const rename = await PageOperation.create({
      actionType: PageActionType.Rename,
      actionStage: PageActionStage.Sub,
      fromPath: FROM,
      toPath: TO,
      page: { _id: new mongoose.Types.ObjectId(), path: FROM },
      user: { _id: new mongoose.Types.ObjectId() },
      unprocessableExpiryDate: new Date(Date.now() + 60_000),
    });
    await moveBatch([movedBeforeTheStop], {
      scope: 'subtree',
      oldPagePathPrefix: FROM,
      newPagePathPrefix: TO,
      operation: {},
    });
    await waitForInstructionsDrained(30_000);
    await PageOperation.updateOne(
      { _id: rename._id },
      {
        $set: {
          unprocessableExpiryDate: new Date(
            Date.now() - RENAME_STUCK_GRACE_MS - 60_000,
          ),
        },
      },
    );

    // While the rename is stopped, a page it has not moved yet is edited.
    const [edited] = leftForTheResume;
    const revision = new mongoose.Types.ObjectId();
    editedBody = `# ${edited.path}\nedited while the rename was stopped\n`;
    await db()
      .collection('revisions')
      .insertOne({ _id: revision, body: editedBody, pageId: edited._id });
    await db()
      .collection('pages')
      .updateOne({ _id: edited._id }, { $set: { revision } });
    await getVaultE2eHandle().dispatcher.onPageChanged({
      type: 'update',
      page: edited,
      revisionId: revision.toString(),
    });
    await waitUntilApplied({
      $or: [
        { 'payload.revisionId': revision.toString() },
        { 'payload.entries.revisionId': revision.toString() },
      ],
    });

    // Precondition: the folder already moved, and the edit went to the old path.
    const stoppedTree = await memberTree();
    expect(stoppedTree[file(edited.path)]).toBe(editedBody);
    expect(stoppedTree[file(movedTo(edited.path))]).toBe(edited.body);

    // The resume: PageService extends the record, then moves the pages left
    // behind in batches, all as one operation.
    resumeStartedAt = new Date();
    await PageOperation.extendExpiryDate(rename._id);
    const resumed: PageUpdateManyEventExtras = {
      scope: 'resumed-subtree',
      oldPagePathPrefix: FROM,
      newPagePathPrefix: TO,
      operation: {},
    };
    for (let i = 0; i < leftForTheResume.length; i += BULK_REINDEX_SIZE) {
      // biome-ignore lint/performance/noAwaitInLoops: batches arrive one after another
      await moveBatch(
        leftForTheResume.slice(i, i + BULK_REINDEX_SIZE),
        resumed,
      );
    }
    // Nothing was held during the rename, so PageService emits no renameFinished.
    await PageOperation.deleteOne({ _id: rename._id });
    await waitForInstructionsDrained(30_000);
  });

  afterAll(async () => {
    await PageOperation.deleteMany({ fromPath: FROM });
    await Promise.all(
      tmpDirs.map((d) => rm(d, { recursive: true, force: true })),
    );
  });

  it('shows every page at the new path with its latest content and nothing at the old path', async () => {
    const [edited, ...unedited] = leftForTheResume;
    expect(await memberTree()).toEqual({
      [file(movedTo(movedBeforeTheStop.path))]: movedBeforeTheStop.body,
      [file(movedTo(edited.path))]: editedBody,
      ...Object.fromEntries(
        unedited.map((page) => [file(movedTo(page.path)), page.body]),
      ),
    });
  });

  it('writes one rename-prefix per namespace and one bulk-upsert per batch for the resume', async () => {
    const ops = (
      await db()
        .collection('vault_instructions')
        .find({ issuedAt: { $gte: resumeStartedAt } })
        .toArray()
    ).map(({ op }) => op);

    expect(ops.sort()).toEqual([
      ...Array<string>(RESUME_BATCHES).fill('bulk-upsert'),
      ...Array<string>(NAMESPACES).fill('rename-prefix'),
    ]);
  });
});
