/**
 * Renames that stop, resume, or overlap another change of the same pages,
 * driven through the real PageService and applied by the real vault-manager.
 *
 * Whatever order the rename, the grant change and vault-manager's work come
 * in, the clone shows what the DB holds once they are done: a page narrowed
 * to only-me is in no other reader's clone, at its old path or its new one.
 */

import { type IUserHasId, PageGrant } from '@growi/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { PageDocument } from '~/server/models/page';
import PageOperation from '~/server/models/page-operation';
import { BULK_REINDEX_SIZE } from '~/server/service/page/consts';
import { deletePageCompletelyBySystem } from '~/server/service/page/delete-page-completely-by-system';

import { resumeRenameToTheEnd } from '../../../../test/setup/resume-rename-to-the-end';
import { getVaultE2eHandle } from '../../../../test/setup/vault-e2e';
import { VAULT_E2E_CONFIG } from './fixture-contract';
import {
  adminTree,
  bodyOf,
  createPages,
  findPage,
  findUser,
  idOf,
  mappedFile,
  memberTree,
  operateAndWait,
  type Page,
  pageModel,
  renamePage,
  runAndWaitUntilPlaced,
  saveWithGrant,
  setV5Compatible,
  waitUntilPlacedSince,
} from './vault-e2e-helpers';

let admin: IUserHasId;

beforeAll(async () => {
  admin = await findUser(VAULT_E2E_CONFIG.admin.userId);
});

// The Crowi instance, and so its PageService, outlives this file.
afterAll(() => {
  vi.restoreAllMocks();
});

const pageService = () => getVaultE2eHandle().crowi.pageService;

const ONLY_ME = { grant: PageGrant.GRANT_OWNER } as const;

type Rename = { readonly from: string; readonly to: string };

const movedTo = ({ from, to }: Rename, path: string): string =>
  `${to}${path.slice(from.length)}`;

// ---------------------------------------------------------------------------
// The batch step of a rename
// ---------------------------------------------------------------------------

type BatchRename = (
  pages: readonly PageDocument[],
  user: IUserHasId,
  options: object,
  rename: { oldPagePathPrefix: string; newPagePathPrefix: string },
) => Promise<void>;

type BatchRenameName = 'renameDescendants' | 'renameDescendantsV4';

/**
 * The private step that writes one batch of a rename (v5 or v4) and announces
 * it. The tests pause a rename right before it, after the batch was read.
 */
const batchRenameSteps = (): Record<BatchRenameName, BatchRename> =>
  pageService() as unknown as Record<BatchRenameName, BatchRename>;

/** Runs `beforeTheMove` after the next batch of a rename was read, before it is written. */
const beforeTheNextBatchMoves = (
  name: BatchRenameName,
  beforeTheMove: () => Promise<unknown>,
): void => {
  const target = batchRenameSteps();
  const original = target[name].bind(target);
  vi.spyOn(target, name).mockImplementationOnce(async (...args) => {
    await beforeTheMove();
    return original(...args);
  });
};

// ---------------------------------------------------------------------------
// A stopped rename
// ---------------------------------------------------------------------------

/**
 * Renames `top` the way a server that dies during the rename leaves it: the
 * page itself is renamed and the record stays in its sub stage, `moved` have
 * been moved by the batches before the stop, the other descendants are still
 * at the old path, and the record has expired so the rename can be resumed.
 */
const stopRenameAfterMoving = async (
  top: Page,
  rename: Rename,
  moved: readonly Page[],
): Promise<void> => {
  const since = new Date();
  vi.spyOn(pageService(), 'renameSubOperation').mockImplementationOnce(
    async () => {
      if (moved.length === 0) return;
      const read = await pageModel()
        .find({ _id: { $in: moved.map((p) => p._id) } })
        .lean<PageDocument[]>();
      await batchRenameSteps().renameDescendants(
        read,
        admin,
        {},
        { oldPagePathPrefix: rename.from, newPagePathPrefix: rename.to },
      );
    },
  );
  await renamePage(top, rename.to, admin);
  await PageOperation.updateOne(
    { fromPath: rename.from },
    { $set: { unprocessableExpiryDate: new Date(Date.now() - 1000) } },
  );
  await waitUntilPlacedSince(since, [top, ...moved].map(idOf));
};

/** Resumes the stopped rename of `top` and waits until vault-manager placed `pages`. */
const resumeRename = async (
  top: Page,
  rename: Rename,
  pages: readonly Page[],
): Promise<void> => {
  const since = new Date();
  const pageOp = await PageOperation.findOne({
    fromPath: rename.from,
  }).orFail();
  await resumeRenameToTheEnd(
    getVaultE2eHandle().crowi,
    await findPage(top._id),
    pageOp,
  );
  await waitUntilPlacedSince(since, pages.map(idOf));
};

// ---------------------------------------------------------------------------
// (a) A grant narrowed while a rename runs
// ---------------------------------------------------------------------------

describe.each([
  {
    name: 'to a sibling path',
    root: '/vault-e2e-overlap-resume-sibling',
    to: 'to',
  },
  {
    name: 'under its own path',
    root: '/vault-e2e-overlap-resume-nested',
    to: 'from/sub',
  },
])('a grant narrowed after a resumed rename $name read the batch, before it moved it', ({
  root,
  to,
}) => {
  const rename: Rename = { from: `${root}/from`, to: `${root}/${to}` };
  let top: Page;
  let page: Page;

  beforeAll(async () => {
    [top, page] = await createPages(
      [rename.from, `${rename.from}/page`],
      admin,
    );
    await stopRenameAfterMoving(top, rename, []);

    // vault-manager has applied the grant change before the batch moves.
    beforeTheNextBatchMoves('renameDescendants', () =>
      runAndWaitUntilPlaced(
        () => saveWithGrant(page, admin, ONLY_ME),
        [idOf(page)],
      ),
    );
    await resumeRename(top, rename, [page]);
  });

  it('moves the page and narrows its grant', async () => {
    const moved = await findPage(page._id);

    expect([moved.path, moved.grant]).toEqual([
      movedTo(rename, page.path),
      PageGrant.GRANT_OWNER,
    ]);
    expect(await adminTree(root)).toEqual({
      [mappedFile(rename.to)]: bodyOf(rename.from),
      [mappedFile(moved.path)]: bodyOf(page.path),
    });
  });

  it('leaves no copy of the page in the clone of the other reader', async () => {
    expect(await memberTree(root)).toEqual({
      [mappedFile(rename.to)]: bodyOf(rename.from),
    });
  });
});

describe('v4 renames overlapping a grant narrowing', () => {
  beforeAll(async () => {
    await setV5Compatible(false);
  });
  afterAll(async () => {
    await setV5Compatible(true);
  });

  describe('narrowed after the rename read the page, before it moved it', () => {
    const ROOT = '/vault-e2e-overlap-v4-read';
    const rename: Rename = { from: `${ROOT}/from`, to: `${ROOT}/to` };
    let pages: Page[];

    beforeAll(async () => {
      pages = await createPages([rename.from, `${rename.from}/page`], admin);
      beforeTheNextBatchMoves('renameDescendantsV4', () =>
        runAndWaitUntilPlaced(
          () => saveWithGrant(pages[1], admin, ONLY_ME),
          [idOf(pages[1])],
        ),
      );
      await operateAndWait(() => renamePage(pages[0], rename.to, admin), {
        root: ROOT,
        placed: pages.map(idOf),
      });
    });

    it('leaves no copy of the page in the clone of the other reader', async () => {
      expect((await findPage(pages[1]._id)).path).toBe(
        movedTo(rename, pages[1].path),
      );
      expect(await memberTree(ROOT)).toEqual({
        [mappedFile(rename.to)]: bodyOf(rename.from),
      });
      expect(await adminTree(ROOT)).toEqual({
        [mappedFile(rename.to)]: bodyOf(rename.from),
        [mappedFile(movedTo(rename, pages[1].path))]: bodyOf(pages[1].path),
      });
    });
  });

  describe('narrowed after the rename moved the page, before vault-manager applied the move', () => {
    const ROOT = '/vault-e2e-overlap-v4-moved';
    const rename: Rename = { from: `${ROOT}/from`, to: `${ROOT}/to` };
    let pages: Page[];

    beforeAll(async () => {
      pages = await createPages([rename.from, `${rename.from}/page`], admin);
      const since = new Date();
      const release = getVaultE2eHandle().holdInstructionWrites();
      try {
        await renamePage(pages[0], rename.to, admin);
        await saveWithGrant(pages[1], admin, ONLY_ME);
      } finally {
        await release();
      }
      await waitUntilPlacedSince(since, pages.map(idOf));
    });

    it('leaves no copy of the page in the clone of the other reader, at the old path or the new one', async () => {
      expect(await memberTree(ROOT)).toEqual({
        [mappedFile(rename.to)]: bodyOf(rename.from),
      });
      expect(await adminTree(ROOT)).toEqual({
        [mappedFile(rename.to)]: bodyOf(rename.from),
        [mappedFile(movedTo(rename, pages[1].path))]: bodyOf(pages[1].path),
      });
    });
  });
});

// ---------------------------------------------------------------------------
// (b) A grant narrowed while a rename has stopped
// ---------------------------------------------------------------------------

describe('a grant narrowed on a page a stopped rename left at its old path', () => {
  const ROOT = '/vault-e2e-overlap-stopped';
  const rename: Rename = { from: `${ROOT}/from`, to: `${ROOT}/to` };
  let top: Page;
  let moved: Page;
  let left: Page;

  beforeAll(async () => {
    [top, moved, left] = await createPages(
      [rename.from, `${rename.from}/moved`, `${rename.from}/left`],
      admin,
    );
    await stopRenameAfterMoving(top, rename, [moved]);
  });

  afterAll(async () => {
    await PageOperation.deleteMany({ fromPath: rename.from });
  });

  it('shows the pages where the DB has them while the rename is stopped', async () => {
    expect(await memberTree(ROOT)).toEqual({
      [mappedFile(rename.to)]: bodyOf(top.path),
      [mappedFile(movedTo(rename, moved.path))]: bodyOf(moved.path),
      [mappedFile(left.path)]: bodyOf(left.path),
    });
  });

  it('removes the page from the clone of the other reader', async () => {
    const since = new Date();
    await saveWithGrant(left, admin, ONLY_ME);
    await waitUntilPlacedSince(since, [idOf(left)]);

    expect(await memberTree(ROOT)).toEqual({
      [mappedFile(rename.to)]: bodyOf(top.path),
      [mappedFile(movedTo(rename, moved.path))]: bodyOf(moved.path),
    });
  });

  it('leaves no copy of the page in that clone once the rename is resumed', async () => {
    await resumeRename(top, rename, [left]);

    expect(await memberTree(ROOT)).toEqual({
      [mappedFile(rename.to)]: bodyOf(top.path),
      [mappedFile(movedTo(rename, moved.path))]: bodyOf(moved.path),
    });
    expect(await adminTree(ROOT)).toEqual({
      [mappedFile(rename.to)]: bodyOf(top.path),
      [mappedFile(movedTo(rename, moved.path))]: bodyOf(moved.path),
      [mappedFile(movedTo(rename, left.path))]: bodyOf(left.path),
    });
  });
});

// ---------------------------------------------------------------------------
// (c) Resuming a stopped rename of more than one batch
// ---------------------------------------------------------------------------

describe('resuming a stopped rename that has more than one batch left', () => {
  const ROOT = '/vault-e2e-overlap-resume';
  const rename: Rename = { from: `${ROOT}/from`, to: `${ROOT}/to` };
  let top: Page;
  let moved: Page;
  let left: Page[];
  let editedBody: string;

  beforeAll(async () => {
    [top, moved, ...left] = await createPages(
      [
        rename.from,
        `${rename.from}/moved`,
        ...Array.from(
          { length: BULK_REINDEX_SIZE + 1 },
          (_, i) => `${rename.from}/page-${String(i).padStart(3, '0')}`,
        ),
      ],
      admin,
    );
    await stopRenameAfterMoving(top, rename, [moved]);

    // While the rename is stopped, a page it has not moved yet is edited.
    const [edited] = left;
    editedBody = `${bodyOf(edited.path)}edited while the rename was stopped\n`;
    const since = new Date();
    await saveWithGrant(
      edited,
      admin,
      { grant: PageGrant.GRANT_PUBLIC },
      editedBody,
    );
    await waitUntilPlacedSince(since, [idOf(edited)]);

    await resumeRename(top, rename, left);
  });

  it('shows every page at the new path with its latest body, and nothing at the old path', async () => {
    const [edited, ...unedited] = left;

    expect(await memberTree(ROOT)).toEqual({
      [mappedFile(rename.to)]: bodyOf(top.path),
      [mappedFile(movedTo(rename, moved.path))]: bodyOf(moved.path),
      [mappedFile(movedTo(rename, edited.path))]: editedBody,
      ...Object.fromEntries(
        unedited.map((page) => [
          mappedFile(movedTo(rename, page.path)),
          bodyOf(page.path),
        ]),
      ),
    });
  });
});

// ---------------------------------------------------------------------------
// A complete deletion while a rename has stopped
// ---------------------------------------------------------------------------

describe('a page deleted completely while a rename that has not moved it is stopped', () => {
  const ROOT = '/vault-e2e-overlap-delete';
  const rename: Rename = { from: `${ROOT}/from`, to: `${ROOT}/to` };

  afterAll(async () => {
    await PageOperation.deleteMany({ fromPath: rename.from });
  });

  it('removes the page from the clone', async () => {
    const [top, moved, left] = await createPages(
      [rename.from, `${rename.from}/moved`, `${rename.from}/left`],
      admin,
    );
    await stopRenameAfterMoving(top, rename, [moved]);

    const since = new Date();
    await deletePageCompletelyBySystem(await findPage(left._id), pageService());
    await waitUntilPlacedSince(since, [idOf(left)]);

    expect(await adminTree(ROOT)).toEqual({
      [mappedFile(rename.to)]: bodyOf(top.path),
      [mappedFile(movedTo(rename, moved.path))]: bodyOf(moved.path),
    });
  });
});
