/**
 * listChildrenTool against the real page listing service and Page model, for
 * children of a user page while security:disableUserPages is toggled.
 */

import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import { RequestContext } from '@mastra/core/request-context';
import mongoose, { type HydratedDocument } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type { PageDocument, PageModel } from '~/server/models/page';
import { configManager } from '~/server/service/config-manager';

import { listChildrenTool } from './list-children-tool';
import type { SuggestPathRequestContextShape } from './request-context';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const OWNER_NAME = `list-children-tool-integ-owner-${WORKER_ID}`;
const OTHER_NAME = `list-children-tool-integ-other-${WORKER_ID}`;
const USER_PARENT = `/user/${OWNER_NAME}`;
const OTHER_PARENT = `/list-children-tool-integ-${WORKER_ID}`;

type ListChildrenToolResult =
  | {
      result: 'ok';
      parentPath: string;
      children: Array<{ path: string }>;
      truncated: boolean;
    }
  | {
      result: 'limit_exceeded' | 'context_error' | 'error';
      reason: string;
    };

describe('listChildrenTool for children of a user page with security:disableUserPages', () => {
  let Page: PageModel;
  let owner: HydratedDocument<IUserHasId>;
  let other: HydratedDocument<IUserHasId>;
  const seededIds: string[] = [];

  const listedPaths = async (parentPath: string): Promise<string[]> => {
    const requestContext = new RequestContext<SuggestPathRequestContextShape>();
    requestContext.set('user', owner);
    requestContext.set('childListingBudget', { limit: 5, used: 0, paths: [] });
    // The Mastra runtime's execute signature is intentionally loose; a single
    // `as never` per arg is unavoidable (same as list-children-tool.spec.ts).
    // biome-ignore lint/style/noNonNullAssertion: createTool always wires execute
    const result = (await listChildrenTool.execute!(
      { parentPath } as never,
      { requestContext } as never,
    )) as ListChildrenToolResult;
    if (result.result !== 'ok') {
      throw new Error(`listChildrenTool answered ${result.result}`);
    }
    return result.children.map((child) => child.path);
  };

  const setUserPagesDisabled = (value: boolean) =>
    configManager.updateConfigs({ 'security:disableUserPages': value });

  beforeAll(async () => {
    await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    const User = mongoose.model<IUserHasId>('User');

    await User.deleteMany({ username: { $in: [OWNER_NAME, OTHER_NAME] } });
    await Page.deleteMany({
      path: { $regex: `^(${USER_PARENT}|${OTHER_PARENT})/` },
    });
    owner = await User.create({
      name: OWNER_NAME,
      username: OWNER_NAME,
      email: `${OWNER_NAME}@example.com`,
    });
    other = await User.create({
      name: OTHER_NAME,
      username: OTHER_NAME,
      email: `${OTHER_NAME}@example.com`,
    });

    // The owner's own public child of a user page, and, as the baseline,
    // another user's owner-only child beside a public one.
    const pages = await Page.insertMany([
      {
        path: `${USER_PARENT}/memo`,
        grant: PageGrant.GRANT_PUBLIC,
        creator: owner._id,
      },
      {
        path: `${OTHER_PARENT}/public`,
        grant: PageGrant.GRANT_PUBLIC,
        creator: other._id,
      },
      {
        path: `${OTHER_PARENT}/owner-only`,
        grant: PageGrant.GRANT_OWNER,
        grantedUsers: [other._id],
        creator: other._id,
      },
    ]);
    seededIds.push(...pages.map((page) => String(page._id)));
  });

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await Page.deleteMany({ _id: { $in: seededIds } });
    await mongoose
      .model('User')
      .deleteMany({ _id: { $in: [owner._id, other._id] } });
  });

  it('leaves a child of a user page out, as it leaves out a page the owner cannot view, while the setting is on', async () => {
    await setUserPagesDisabled(true);

    expect(await listedPaths(USER_PARENT)).toEqual([]);
    expect(await listedPaths(OTHER_PARENT)).toEqual([`${OTHER_PARENT}/public`]);
  });

  it('lists the child of the user page again once the setting is turned back off', async () => {
    await setUserPagesDisabled(true);
    await setUserPagesDisabled(false);

    expect(await listedPaths(USER_PARENT)).toEqual([`${USER_PARENT}/memo`]);
  });
});
