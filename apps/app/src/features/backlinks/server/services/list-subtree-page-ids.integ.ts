import mongoose, { type Types } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type { PageDocument, PageModel } from '~/server/models/page';

import { forEachSubtreePageId } from './list-subtree-page-ids';

/*
 * The pages a `syncDescendantsUpdate` re-extracts: the ones at and under a path that the drain
 * would index (design.md § Event Contract).
 */
describe('forEachSubtreePageId (integration)', () => {
  const PREFIX = '/backlinks-list-subtree-test';

  let Page: PageModel;

  const createPage = async (
    path: string,
    fields: Partial<PageDocument> = {},
  ): Promise<Types.ObjectId> => {
    const page = await Page.create({
      path: `${PREFIX}${path}`,
      grant: Page.GRANT_PUBLIC,
      isEmpty: false,
      ...fields,
    });
    return page._id;
  };

  const listIds = async (path: string): Promise<string[]> => {
    const ids: string[] = [];
    await forEachSubtreePageId(`${PREFIX}${path}`, (pageId) =>
      ids.push(pageId),
    );
    return ids.sort();
  };

  const hex = (ids: Types.ObjectId[]): string[] =>
    ids.map((id) => id.toString()).sort();

  beforeAll(async () => {
    await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
  });

  afterEach(async () => {
    await Page.deleteMany({ path: new RegExp(`^${PREFIX}`) });
  });

  it('lists the page at the path and every page under it', async () => {
    const subtree = [
      await createPage('/top'),
      await createPage('/top/child'),
      await createPage('/top/child/grandchild'),
    ];

    expect(await listIds('/top')).toEqual(hex(subtree));
  });

  it('excludes pages outside the subtree, including a sibling sharing the path prefix', async () => {
    const top = await createPage('/top');
    await createPage('/top-other');
    await createPage('/elsewhere');

    expect(await listIds('/top')).toEqual(hex([top]));
  });

  it('excludes deleted and empty pages, keeping legacy pages that lack status and isEmpty', async () => {
    const top = await createPage('/top');
    await createPage('/top/deleted', { status: Page.STATUS_DELETED });
    await createPage('/top/empty', { isEmpty: true });
    // Written past the schema so the fields are truly absent, as on a page from before they existed.
    const { insertedId: legacy } = await Page.collection.insertOne({
      path: `${PREFIX}/top/legacy`,
      grant: Page.GRANT_PUBLIC,
    });

    expect(await listIds('/top')).toEqual(hex([top, legacy]));
  });

  it('treats regex metacharacters in the path literally', async () => {
    const top = await createPage('/a.b(c)');
    // Unescaped, `.` and `(c)` would match this path.
    await createPage('/aXbc/child');

    expect(await listIds('/a.b(c)')).toEqual(hex([top]));
  });
});
