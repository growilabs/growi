/**
 * PageService operations, applied by the real vault-manager, as clone readers see them.
 *
 * Every operation goes through the real PageService; its page events reach
 * vault-manager through the page notifier the E2E setup wires, and each test
 * compares the clones with what the DB holds afterwards.
 */

import {
  GroupType,
  type IGrantedGroup,
  type IUserHasId,
  PageGrant,
} from '@growi/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PageActionOnGroupDelete } from '~/interfaces/user-group';
import { RevisionConflictError } from '~/server/models/errors';
import UserGroup from '~/server/models/user-group';
import UserGroupRelation from '~/server/models/user-group-relation';
import { BULK_REINDEX_SIZE } from '~/server/service/page/consts';

import { getVaultE2eHandle } from '../../../../test/setup/vault-e2e';
import { VAULT_E2E_CONFIG } from './fixture-contract';
import {
  ACTIVITY_PARAMETERS,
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
} from './vault-e2e-helpers';

let admin: IUserHasId;
let member: IUserHasId;

beforeAll(async () => {
  admin = await findUser(VAULT_E2E_CONFIG.admin.userId);
  member = await findUser(VAULT_E2E_CONFIG.member.userId);
});

const pageService = () => getVaultE2eHandle().crowi.pageService;

/** The clone files of the pages, each with the body it was created with. */
const filesOf = (
  pages: readonly { readonly path: string }[],
): Record<string, string> =>
  Object.fromEntries(
    pages.map((page) => [mappedFile(page.path), bodyOf(page.path)]),
  );

/** The clone files after the pages moved from `from` to `to`, with their bodies unchanged. */
const movedFilesOf = (
  pages: readonly { readonly path: string }[],
  from: string,
  to: string,
): Record<string, string> =>
  Object.fromEntries(
    pages.map((page) => [
      mappedFile(`${to}${page.path.slice(from.length)}`),
      bodyOf(page.path),
    ]),
  );

const childPaths = (parent: string, count: number): string[] =>
  Array.from(
    { length: count },
    (_, i) => `${parent}/page-${String(i).padStart(3, '0')}`,
  );

describe('grant changes', () => {
  it('removes a page narrowed to only-me from the clone of a user who could read it before', async () => {
    const ROOT = '/vault-e2e-narrow';
    const [page] = await createPages([`${ROOT}/page`], admin);
    expect(await memberTree(ROOT)).toEqual(filesOf([page]));

    await runAndWaitUntilPlaced(
      () => saveWithGrant(page, admin, { grant: PageGrant.GRANT_OWNER }),
      [idOf(page)],
    );

    expect(await memberTree(ROOT)).toEqual({});
    expect(await adminTree(ROOT)).toEqual(filesOf([page]));
  });

  it("moves a page another user made only-me to that user's clone, out of its creator's", async () => {
    const ROOT = '/vault-e2e-only-me-by-other';
    const [page] = await createPages([`${ROOT}/page`], admin);
    expect(await adminTree(ROOT)).toEqual(filesOf([page]));

    await runAndWaitUntilPlaced(
      () => saveWithGrant(page, member, { grant: PageGrant.GRANT_OWNER }),
      [idOf(page)],
    );

    expect(await adminTree(ROOT)).toEqual({});
    expect(await memberTree(ROOT)).toEqual(filesOf([page]));
  });

  it('shows a page made public again after only-me in every clone', async () => {
    const ROOT = '/vault-e2e-round-trip';
    const [page] = await createPages([`${ROOT}/page`], admin);
    await runAndWaitUntilPlaced(
      () => saveWithGrant(page, admin, { grant: PageGrant.GRANT_OWNER }),
      [idOf(page)],
    );
    expect(await memberTree(ROOT)).toEqual({});

    await runAndWaitUntilPlaced(
      () => saveWithGrant(page, admin, { grant: PageGrant.GRANT_PUBLIC }),
      [idOf(page)],
    );

    expect(await memberTree(ROOT)).toEqual(filesOf([page]));
    expect(await adminTree(ROOT)).toEqual(filesOf([page]));
  });

  it('shows the new body of a page edited without a grant change', async () => {
    const ROOT = '/vault-e2e-body-edit';
    const [page] = await createPages([`${ROOT}/page`], admin);
    const edited = `${bodyOf(page.path)}edited\n`;

    await runAndWaitUntilPlaced(
      () =>
        saveWithGrant(page, admin, { grant: PageGrant.GRANT_PUBLIC }, edited),
      [idOf(page)],
    );

    expect(await memberTree(ROOT)).toEqual({ [mappedFile(page.path)]: edited });
  });

  it('keeps a page in the clones when a save narrowing its grant loses a revision conflict', async () => {
    const ROOT = '/vault-e2e-conflict';
    const [page] = await createPages([`${ROOT}/page`], admin);

    await expect(
      pageService().updatePage(
        await findPage(page._id),
        'updated body',
        bodyOf(page.path),
        admin,
        {
          grant: PageGrant.GRANT_OWNER,
          expectedRevisionId: idOf(page), // not a revision of the page
        },
      ),
    ).rejects.toThrow(RevisionConflictError);

    expect((await findPage(page._id)).grant).toBe(PageGrant.GRANT_PUBLIC);
    expect(await memberTree(ROOT)).toEqual(filesOf([page]));
  });

  it('removes a page that is not on the page tree from the clone once it is narrowed to only-me', async () => {
    const ROOT = '/vault-e2e-off-tree';
    const [page] = await createPages([`${ROOT}/page`], admin);
    // A page saved before the v5 page tree has no parent.
    await pageModel().updateOne({ _id: page._id }, { $set: { parent: null } });

    await runAndWaitUntilPlaced(
      () => saveWithGrant(page, admin, { grant: PageGrant.GRANT_OWNER }),
      [idOf(page)],
    );

    expect(await memberTree(ROOT)).toEqual({});
  });
});

describe('rename', () => {
  it('moves the file of a renamed page and removes the old one', async () => {
    const ROOT = '/vault-e2e-rename-single';
    const [page] = await createPages([`${ROOT}/before`], admin);
    expect(await memberTree(ROOT)).toEqual(filesOf([page]));

    await operateAndWait(() => renamePage(page, `${ROOT}/after`, admin), {
      root: ROOT,
      placed: [idOf(page)],
    });

    expect(await memberTree(ROOT)).toEqual({
      [mappedFile(`${ROOT}/after`)]: bodyOf(page.path),
    });
  });

  it('moves every descendant of a subtree renamed in more than one batch', async () => {
    const ROOT = '/vault-e2e-rename-batches';
    const FROM = `${ROOT}/from`;
    const TO = `${ROOT}/to`;
    const pages = await createPages(
      [FROM, ...childPaths(FROM, BULK_REINDEX_SIZE + 1)],
      admin,
    );

    await operateAndWait(() => renamePage(pages[0], TO, admin), {
      root: ROOT,
      placed: pages.map(idOf),
    });

    expect(await memberTree(ROOT)).toEqual(movedFilesOf(pages, FROM, TO));
  });

  it('keeps the files already in the destination directory', async () => {
    const ROOT = '/vault-e2e-rename-merge';
    // `existing` makes an empty page at the destination, which a rename may take over.
    const [existing, ...pages] = await createPages(
      [`${ROOT}/to/existing`, `${ROOT}/from`, `${ROOT}/from/x`],
      admin,
    );

    await operateAndWait(() => renamePage(pages[0], `${ROOT}/to`, admin), {
      root: ROOT,
      placed: pages.map(idOf),
    });

    expect(await memberTree(ROOT)).toEqual({
      ...filesOf([existing]),
      ...movedFilesOf(pages, `${ROOT}/from`, `${ROOT}/to`),
    });
  });

  it('moves the subtree to the literal new path when it contains $ sequences', async () => {
    const ROOT = '/vault-e2e-rename-dollar';
    const FROM = `${ROOT}/from`;
    const TO = `${ROOT}/n$&y$$z`;
    const pages = await createPages([FROM, `${FROM}/child`], admin);

    await operateAndWait(() => renamePage(pages[0], TO, admin), {
      root: ROOT,
      placed: pages.map(idOf),
    });

    expect(await memberTree(ROOT)).toEqual({
      'vault-e2e-rename-dollar/n$&y$$z.md': bodyOf(FROM),
      'vault-e2e-rename-dollar/n$&y$$z/child.md': bodyOf(`${FROM}/child`),
    });
  });

  it('puts the files back at the original paths when a subtree is renamed back', async () => {
    const ROOT = '/vault-e2e-rename-back';
    const FROM = `${ROOT}/from`;
    const TO = `${ROOT}/to`;
    const pages = await createPages([FROM, `${FROM}/child`], admin);

    await operateAndWait(() => renamePage(pages[0], TO, admin), {
      root: ROOT,
      placed: pages.map(idOf),
    });
    await operateAndWait(() => renamePage(pages[0], FROM, admin), {
      root: ROOT,
      placed: pages.map(idOf),
    });

    expect(await memberTree(ROOT)).toEqual(filesOf(pages));
  });
});

describe('complete deletion', () => {
  const deleteCompletely = (page: Page, isRecursively: boolean) =>
    pageService().deleteCompletely(
      page,
      admin,
      {},
      isRecursively,
      false,
      ACTIVITY_PARAMETERS,
    );

  it('removes the file of a page deleted completely without the trash', async () => {
    const ROOT = '/vault-e2e-delete-completely';
    const [kept, deleted] = await createPages(
      [`${ROOT}/kept`, `${ROOT}/deleted`],
      admin,
    );

    await operateAndWait(
      async () => deleteCompletely(await findPage(deleted._id), false),
      { root: ROOT, placed: [idOf(deleted)] },
    );

    expect(await adminTree(ROOT)).toEqual(filesOf([kept]));
  });

  it('removes every file of a subtree deleted completely without the trash', async () => {
    const ROOT = '/vault-e2e-delete-completely-subtree';
    const pages = await createPages(
      [`${ROOT}/top`, `${ROOT}/top/a`, `${ROOT}/top/a/b`],
      admin,
    );

    await operateAndWait(
      async () => deleteCompletely(await findPage(pages[0]._id), true),
      { root: ROOT, placed: pages.map(idOf) },
    );

    expect(await adminTree(ROOT)).toEqual({});
  });

  it('keeps the file of a page out of the clones once it is put in the trash and deleted completely from there', async () => {
    const ROOT = '/vault-e2e-delete-from-trash';
    const [page] = await createPages([`${ROOT}/page`], admin);

    const trashed: Page = await operateAndWait(
      async () =>
        pageService().deletePage(
          await findPage(page._id),
          admin,
          {},
          false,
          ACTIVITY_PARAMETERS,
        ),
      { root: ROOT, placed: [idOf(page)] },
    );
    expect(await adminTree(ROOT)).toEqual({});

    await operateAndWait(
      async () => deleteCompletely(await findPage(trashed._id), false),
      { root: ROOT, placed: [idOf(page)] },
    );

    expect(await adminTree(ROOT)).toEqual({});
    expect(await adminTree(`/trash${ROOT}`)).toEqual({});
  });
});

describe('restore from the trash', () => {
  it('shows a single page restored from the trash at its old path', async () => {
    const ROOT = '/vault-e2e-restore-single';
    const [page] = await createPages([`${ROOT}/page`], admin);
    const trashed: Page = await operateAndWait(
      async () =>
        pageService().deletePage(
          await findPage(page._id),
          admin,
          {},
          false,
          ACTIVITY_PARAMETERS,
        ),
      { root: ROOT, placed: [idOf(page)] },
    );
    expect(await memberTree(ROOT)).toEqual({});

    await operateAndWait(
      async () =>
        pageService().revertDeletedPage(
          await findPage(trashed._id),
          admin,
          {},
          false,
          ACTIVITY_PARAMETERS,
        ),
      { root: ROOT, placed: [idOf(page)] },
    );

    expect(await memberTree(ROOT)).toEqual(filesOf([page]));
  });
});

describe('two pages claiming the same file', () => {
  // `con` is a reserved name on Windows, so both pages are cloned as `_con.md`.
  const ROOT = '/vault-e2e-overlap';
  const FILE = 'vault-e2e-overlap/_con.md';
  let older: Page;
  let newer: Page;

  beforeAll(async () => {
    [older, newer] = await createPages([`${ROOT}/_con`, `${ROOT}/con`], admin);
  });

  it('shows the older page', async () => {
    expect(await memberTree(ROOT)).toEqual({ [FILE]: bodyOf(older.path) });
  });

  it('shows the other page once the shown one is deleted', async () => {
    await operateAndWait(
      async () =>
        pageService().deleteCompletely(
          await findPage(older._id),
          admin,
          {},
          false,
          false,
          ACTIVITY_PARAMETERS,
        ),
      { root: ROOT, placed: [idOf(older)] },
    );

    expect(await memberTree(ROOT)).toEqual({ [FILE]: bodyOf(newer.path) });
  });

  it('removes the file once no page claims it', async () => {
    await operateAndWait(
      async () =>
        pageService().deleteCompletely(
          await findPage(newer._id),
          admin,
          {},
          false,
          false,
          ACTIVITY_PARAMETERS,
        ),
      { root: ROOT, placed: [idOf(newer)] },
    );

    expect(await memberTree(ROOT)).toEqual({});
  });
});

/** Subtree restore and duplicate, which write the descendants in bulk. */
const subtreeWrittenInBulk = (
  version: 'v5' | 'v4',
  { setUp }: { setUp?: () => void } = {},
) =>
  describe(`subtrees written in bulk (${version})`, () => {
    setUp?.();

    it('shows every page of a subtree restored from the trash at its old path', async () => {
      const ROOT = `/vault-e2e-${version}-restore`;
      const pages = await createPages(
        [`${ROOT}/top`, `${ROOT}/top/a`, `${ROOT}/top/a/b`],
        admin,
      );
      const trashed: Page = await operateAndWait(
        async () =>
          pageService().deletePage(
            await findPage(pages[0]._id),
            admin,
            {},
            true,
            ACTIVITY_PARAMETERS,
          ),
        { root: ROOT, placed: pages.map(idOf) },
      );
      expect(await memberTree(ROOT)).toEqual({});

      await operateAndWait(
        async () =>
          pageService().revertDeletedPage(
            await findPage(trashed._id),
            admin,
            {},
            true,
            ACTIVITY_PARAMETERS,
          ),
        {
          root: ROOT,
          placed: [idOf(pages[0])],
          reconciledSubtree: `${ROOT}/top`,
        },
      );

      expect(await memberTree(ROOT)).toEqual(filesOf(pages));
    });

    it('shows every page of a duplicated subtree at the new path, keeping the original', async () => {
      const ROOT = `/vault-e2e-${version}-duplicate`;
      const FROM = `${ROOT}/from`;
      const TO = `${ROOT}/to`;
      const pages = await createPages(
        [FROM, `${FROM}/a`, `${FROM}/a/b`],
        admin,
      );

      await operateAndWait(
        async () =>
          pageService().duplicate(
            await findPage(pages[0]._id),
            TO,
            admin,
            true,
            false,
          ),
        { root: ROOT, reconciledSubtree: TO },
      );

      expect(await memberTree(ROOT)).toEqual({
        ...filesOf(pages),
        ...movedFilesOf(pages, FROM, TO),
      });
    });

    it('moves every descendant of a renamed subtree', async () => {
      const ROOT = `/vault-e2e-${version}-rename`;
      const FROM = `${ROOT}/from`;
      const TO = `${ROOT}/to`;
      const pages = await createPages(
        [FROM, `${FROM}/a`, `${FROM}/a/b`],
        admin,
      );

      await operateAndWait(() => renamePage(pages[0], TO, admin), {
        root: ROOT,
        placed: pages.map(idOf),
      });

      expect(await memberTree(ROOT)).toEqual(movedFilesOf(pages, FROM, TO));
    });
  });

subtreeWrittenInBulk('v5');
subtreeWrittenInBulk('v4', {
  setUp: () => {
    // Pages created under the v4 process have no parent, as legacy pages do.
    beforeAll(async () => {
      await setV5Compatible(false);
    });
    afterAll(async () => {
      await setV5Compatible(true);
    });
  },
});

describe('group deletion', () => {
  const groupOf = (id: IGrantedGroup['item']): IGrantedGroup => ({
    type: GroupType.userGroup,
    item: id,
  });

  /** A group of `users`, and a page of the admin's granted to it. */
  const createGroupPage = async (
    path: string,
    users: readonly IUserHasId[],
  ): Promise<{ group: IGrantedGroup; page: Page }> => {
    const group = await UserGroup.create({ name: path });
    await UserGroupRelation.insertMany(
      users.map((user) => ({ relatedGroup: group._id, relatedUser: user._id })),
    );
    const [page] = await createPages([path], admin, {
      grant: PageGrant.GRANT_USER_GROUP,
      grantUserGroupIds: [groupOf(group._id)],
    });
    return { group: groupOf(group._id), page };
  };

  const removeGroup = (
    group: IGrantedGroup,
    action: PageActionOnGroupDelete,
    transferTo?: IGrantedGroup,
  ) =>
    getVaultE2eHandle().crowi.userGroupService.removeCompletelyByRootGroupId(
      group.item,
      action,
      admin,
      transferTo,
    );

  it('shows the pages of a group deleted with "publicize" to every reader', async () => {
    const ROOT = '/vault-e2e-group-publicize';
    const { group, page } = await createGroupPage(`${ROOT}/page`, [admin]);
    expect(await memberTree(ROOT)).toEqual({});

    await operateAndWait(
      () => removeGroup(group, PageActionOnGroupDelete.publicize),
      { root: ROOT, placed: [idOf(page)] },
    );

    expect(await memberTree(ROOT)).toEqual(filesOf([page]));
  });

  it('moves the pages of a group deleted with "transfer" to the readers of the other group only', async () => {
    const ROOT = '/vault-e2e-group-transfer';
    const { group, page } = await createGroupPage(`${ROOT}/page`, [admin]);
    const target = await UserGroup.create({ name: `${ROOT}/target` });
    await UserGroupRelation.create({
      relatedGroup: target._id,
      relatedUser: member._id,
    });
    expect(await adminTree(ROOT)).toEqual(filesOf([page]));
    expect(await memberTree(ROOT)).toEqual({});

    await operateAndWait(
      () =>
        removeGroup(
          group,
          PageActionOnGroupDelete.transfer,
          groupOf(target._id),
        ),
      { root: ROOT, placed: [idOf(page)] },
    );

    expect(await memberTree(ROOT)).toEqual(filesOf([page]));
    expect(await adminTree(ROOT)).toEqual({});
  });
});
