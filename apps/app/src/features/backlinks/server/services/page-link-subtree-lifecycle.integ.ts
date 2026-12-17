import type { IUserHasId } from '@growi/core';
import mongoose, { type HydratedDocument, type Types } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import PageOperation from '~/server/models/page-operation';
import { prisma } from '~/utils/prisma';

import { ensurePageLinkIndexes } from '../models/page-link-indexes';
import { findUserGroupIdsForViewer } from './find-user-group-ids-for-viewer';

// pagelinks is prisma-only, and the harness skips migrations on the in-memory MongoDB.
beforeAll(async () => {
  const db = mongoose.connection.db;
  if (db == null) throw new Error('no mongoose connection');
  await ensurePageLinkIndexes(db);
});

/*
 * B3.5 — a subtree written in bulk is re-extracted page by page (requirements 3.1, 3.2).
 *
 * A recursive duplicate inserts the copied descendants with no per-page event, and a rename moves
 * pages without one. Instead, a duplicate emits `copyDescendants` for each batch of copies, and a
 * rename emits `rename` for its page and `updateMany` for each batch of descendants it moves. Each
 * spec drives the real crowi.pageService call so those events actually fire: a hand-written insert
 * or path update would emit nothing and leave the subscriptions unexercised.
 *
 * Both operations finish their descendants in a sub-operation the call does not await, so each
 * spec waits for its PageOperation to clear, then for the drain's write, before it asserts or ends.
 */
const WAIT_OPTIONS = { timeout: 15_000, interval: 100 };

// Twice the waitFor window, so a regression fails with the assertion message instead of
// a bare test timeout.
describe('Backlinks B3.5 (subtree lifecycle integration)', {
  timeout: WAIT_OPTIONS.timeout * 2,
}, () => {
  const PREFIX = '/backlinks-b35-subtree-lifecycle-test';
  const USERNAME = 'b35-subtree-viewer';
  const activityParameters = {
    ip: '::ffff:127.0.0.1',
    endpoint: '/_api/v3/pages/rename',
  };

  let crowi: Crowi;
  let Page: PageModel;
  // biome-ignore lint/suspicious/noExplicitAny: the User model is an untyped JS model in GROWI; typing it precisely fights mongoose generics for no gain in a test.
  let User: any;

  let container: HydratedDocument<PageDocument>;
  let viewer: IUserHasId;

  // --- helpers -----------------------------------------------------------

  // Gives the page a body without emitting any event, so it has no rows until something
  // re-extracts it.
  const seedBody = async (
    page: HydratedDocument<PageDocument>,
    body: string,
  ): Promise<void> => {
    const revision = await prisma.revisions.create({
      data: { pageId: page._id.toString(), body },
    });
    const revisionId = new mongoose.Types.ObjectId(revision.id);
    page.revision = revisionId;
    await Page.updateOne({ _id: page._id }, { revision: revisionId });
  };

  // The tree must be real (parent links, a revision per page): the duplicate walks descendants
  // by `parent` and copies their current revisions.
  const createPage = async (
    path: string,
    options: { parent?: Types.ObjectId; body?: string } = {},
  ): Promise<HydratedDocument<PageDocument>> => {
    const page = await Page.create({
      path: `${PREFIX}${path}`,
      grant: Page.GRANT_PUBLIC,
      isEmpty: false,
      parent: options.parent ?? container._id,
      creator: viewer._id,
      lastUpdateUser: viewer._id,
    });
    await seedBody(page, options.body ?? '');
    return page;
  };

  const createIndexedPage = async (
    path: string,
    body: string,
  ): Promise<HydratedDocument<PageDocument>> => {
    const page = await createPage(path, { body });
    crowi.events.page.emit('create', page);
    await waitForOutboundCount(page._id, 1);
    return page;
  };

  const outboundRows = (fromPage: Types.ObjectId) =>
    prisma.pagelinks.findMany({
      where: { fromPageId: fromPage.toString() },
      select: { toPath: true, toPageId: true },
      orderBy: { toPath: 'asc' },
    });

  const waitForOutboundCount = (
    fromPage: Types.ObjectId,
    count: number,
  ): Promise<void> =>
    vi.waitFor(async () => {
      expect(
        await prisma.pagelinks.count({
          where: { fromPageId: fromPage.toString() },
        }),
      ).toBe(count);
    }, WAIT_OPTIONS);

  const readBacklinks = async (toPageId: Types.ObjectId) =>
    crowi.pageLinkService.findBacklinks(
      toPageId,
      viewer,
      await findUserGroupIdsForViewer(viewer),
    );

  // Neither call awaits its sub-operation; wait until it deletes its PageOperation, or it
  // outlives the spec and runs into afterEach's cleanup and the worker's disconnect.
  const waitForOperationSettled = (fromPath: string): Promise<void> =>
    vi.waitFor(async () => {
      expect(await PageOperation.findOne({ fromPath })).toBeNull();
    }, WAIT_OPTIONS);

  const duplicateRecursivelyAndSettle = async (
    page: HydratedDocument<PageDocument>,
    newPagePath: string,
  ): Promise<void> => {
    await crowi.pageService.duplicate(page, newPagePath, viewer, true, false);
    await waitForOperationSettled(page.path);
  };

  const renameRecursivelyAndSettle = async (
    page: HydratedDocument<PageDocument>,
    newPagePath: string,
  ): Promise<void> => {
    const fromPath = page.path;
    await crowi.pageService.renamePage(
      page,
      newPagePath,
      viewer,
      { isRecursively: true, createRedirectPage: true },
      activityParameters,
    );
    await waitForOperationSettled(fromPath);
  };

  const findPageAt = async (
    path: string,
  ): Promise<HydratedDocument<PageDocument>> => {
    const page = await Page.findOne({ path });
    if (page == null) throw new Error(`no page at ${path}`);
    return page;
  };

  // --- lifecycle ---------------------------------------------------------

  beforeAll(async () => {
    crowi = await getInstance();
    // A fresh test crowi defaults this to false, which would route both operations through
    // their v4 branches instead.
    await crowi.configManager.updateConfig('app:isV5Compatible', true);
    Page = mongoose.model<PageDocument, PageModel>('Page');
    User = mongoose.model('User');

    const rootPage =
      (await Page.findOne({ path: '/' })) ??
      (await Page.create({ path: '/', grant: Page.GRANT_PUBLIC }));

    // Leftovers from an aborted run would trip the unique username/email index.
    await User.deleteMany({ username: USERNAME });
    await User.create({
      name: USERNAME,
      username: USERNAME,
      email: `${USERNAME}@example.com`,
    });
    viewer = await User.findOne({ username: USERNAME });

    // A real parent for every seeded page, so the duplicate and rename destinations below
    // find their parent instead of creating one.
    container = await Page.create({
      path: PREFIX,
      grant: Page.GRANT_PUBLIC,
      isEmpty: false,
      parent: rootPage._id,
    });
  });

  afterEach(async () => {
    // Also matches /trash… and the redirects a rename leaves behind.
    const seededPaths = new RegExp(`^(/trash)?${PREFIX}/`);
    const pages = await Page.find({ path: seededPaths }).select('_id');
    const ids = pages.map((p) => p._id.toString());
    await prisma.pagelinks.deleteMany({ where: { fromPageId: { in: ids } } });
    await prisma.revisions.deleteMany({ where: { pageId: { in: ids } } });
    await Page.deleteMany({ path: seededPaths });
    await prisma.pageredirects.deleteMany({
      where: { fromPath: { startsWith: `${PREFIX}/` } },
    });
  });

  afterAll(async () => {
    await prisma.revisions.deleteMany({
      where: { pageId: container._id.toString() },
    });
    await Page.deleteOne({ _id: container._id });
    await User.deleteMany({ username: USERNAME });
  });

  // --- specs -------------------------------------------------------------

  // The copied root is created through PageService.create, which emits `create` on its own;
  // only the descendants depend on `copyDescendants`, so both duplicate specs aim at a child.

  it("indexes a recursive duplicate's copied descendants as backlink sources (3.1)", async () => {
    const target = await createPage('/target');
    const original = await createPage('/dup-src');
    await createPage('/dup-src/child', {
      parent: original._id,
      body: `[to target](${target.path})`,
    });

    await duplicateRecursivelyAndSettle(original, `${PREFIX}/dup-copy`);
    const copiedChild = await findPageAt(`${PREFIX}/dup-copy/child`);

    // Only the copy: the seeded original was never extracted, so it has no rows of its own.
    await vi.waitFor(async () => {
      expect(await readBacklinks(target._id)).toEqual([
        { pageId: copiedChild._id.toString(), path: copiedChild.path },
      ]);
    }, WAIT_OPTIONS);
  });

  it('resolves an existing link to a path a recursive duplicate copies a page to (3.2)', async () => {
    const original = await createPage('/dup-src');
    await createPage('/dup-src/child', { parent: original._id });
    const copiedChildPath = `${PREFIX}/dup-copy/child`;
    const linker = await createIndexedPage(
      '/linker',
      `[to the copy](${copiedChildPath})`,
    );
    expect(await outboundRows(linker._id)).toEqual([
      { toPath: copiedChildPath, toPageId: null },
    ]);

    await duplicateRecursivelyAndSettle(original, `${PREFIX}/dup-copy`);
    const copiedChild = await findPageAt(copiedChildPath);

    await vi.waitFor(async () => {
      expect(await outboundRows(linker._id)).toEqual([
        { toPath: copiedChildPath, toPageId: copiedChild._id.toString() },
      ]);
    }, WAIT_OPTIONS);
  });

  it("re-resolves a moved page's relative link against its new location on a rename (3.1, 3.2)", async () => {
    const ancestor = await createPage('/rn-a');
    const sibling = await createPage('/rn-a/sibling', {
      parent: ancestor._id,
    });
    const child = await createPage('/rn-a/child', {
      parent: ancestor._id,
      body: '[to sibling](./sibling)',
    });
    crowi.events.page.emit('create', child);
    await waitForOutboundCount(child._id, 1);
    expect(await outboundRows(child._id)).toEqual([
      { toPath: `${PREFIX}/rn-a/sibling`, toPageId: sibling._id.toString() },
    ]);

    await renameRecursivelyAndSettle(ancestor, `${PREFIX}/rn-b`);

    // The body is unchanged; the stored toPath follows the page to its new location.
    await vi.waitFor(async () => {
      expect(await outboundRows(child._id)).toEqual([
        { toPath: `${PREFIX}/rn-b/sibling`, toPageId: sibling._id.toString() },
      ]);
    }, WAIT_OPTIONS);
  });

  // The rename logs the failed redirect insert and carries on, so the moved pages must
  // already have been announced by then.
  it("re-resolves a moved page's relative link even when the descendants' redirects fail to insert (3.1, 3.2)", async () => {
    const ancestor = await createPage('/rn-a');
    const sibling = await createPage('/rn-a/sibling', {
      parent: ancestor._id,
    });
    const child = await createPage('/rn-a/child', {
      parent: ancestor._id,
      body: '[to sibling](./sibling)',
    });
    crowi.events.page.emit('create', child);
    await waitForOutboundCount(child._id, 1);

    const redirectInsert = vi
      .spyOn(prisma.pageredirects, 'createManyIgnoringDuplicates')
      .mockRejectedValue(new Error('redirect insert failed'));
    try {
      await renameRecursivelyAndSettle(ancestor, `${PREFIX}/rn-b`);
    } finally {
      redirectInsert.mockRestore();
    }

    await vi.waitFor(async () => {
      expect(await outboundRows(child._id)).toEqual([
        { toPath: `${PREFIX}/rn-b/sibling`, toPageId: sibling._id.toString() },
      ]);
    }, WAIT_OPTIONS);
  });

  // A page with no descendants: only the renamed page itself is re-extracted. A relative link
  // resolves against the page's directory, so the rename must change the parent to move it.
  it("re-resolves the renamed page's own relative link on a rename (3.1, 3.2)", async () => {
    const destination = await createPage('/rn-dest');
    const neighbour = await createPage('/rn-dest/neighbour', {
      parent: destination._id,
    });
    const renamed = await createIndexedPage(
      '/rn-solo',
      '[to neighbour](./neighbour)',
    );
    expect(await outboundRows(renamed._id)).toEqual([
      { toPath: `${PREFIX}/neighbour`, toPageId: null },
    ]);

    await renameRecursivelyAndSettle(renamed, `${PREFIX}/rn-dest/rn-solo`);

    await vi.waitFor(async () => {
      expect(await outboundRows(renamed._id)).toEqual([
        {
          toPath: `${PREFIX}/rn-dest/neighbour`,
          toPageId: neighbour._id.toString(),
        },
      ]);
    }, WAIT_OPTIONS);
  });
});
