/**
 * The collaborative-editing (Yjs) upgrade for user pages while
 * security:disableUserPages is toggled.
 *
 * The real upgrade handler decides against the real Page model. The test
 * calls the handler directly with a real IncomingMessage instead of opening a
 * WebSocket: the decision is all the handler returns, and the socket only
 * receives the matching status line. Passport's session lookup is replaced by
 * a passthrough and the requester is set as `req.user`, standing in for a
 * logged-in session.
 */

import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import type { RequestHandler } from 'express';
import mongoose, { type HydratedDocument } from 'mongoose';
import passport from 'passport';

import { getInstance } from '^/test/setup/crowi';

import type { PageDocument, PageModel } from '../../models/page';
import { configManager } from '../config-manager';
import { createUpgradeHandler, type UpgradeResult } from './upgrade-handler';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const OWNER_NAME = `yjs-upgrade-user-pages-owner-${WORKER_ID}`;
const OTHER_NAME = `yjs-upgrade-user-pages-other-${WORKER_ID}`;
const USER_PAGE_PATH = `/user/${OWNER_NAME}/memo`;
const FORBIDDEN_PATH = `/yjs-upgrade-user-pages-${WORKER_ID}/owner-only`;

const passthrough: RequestHandler = (_req, _res, next) => next();

describe('Yjs upgrade for user pages with security:disableUserPages', () => {
  let Page: PageModel;
  let owner: HydratedDocument<IUserHasId>;
  let other: HydratedDocument<IUserHasId>;
  let handleUpgrade: ReturnType<typeof createUpgradeHandler>;
  const ids = { usersTop: '', userPage: '', forbidden: '' };
  let usersTopCreatedHere = false;
  let usersTopOriginal: { isEmpty: boolean; grant: number } | undefined;

  const upgrade = (pageId: string): Promise<UpgradeResult> => {
    const req: IncomingMessage & { user?: IUserHasId } = new IncomingMessage(
      new Socket(),
    );
    req.url = `/yjs/${pageId}`;
    req.headers = {};
    req.user = owner;
    const socket = new Socket();
    socket.write = () => true;
    return handleUpgrade(req, socket, Buffer.alloc(0));
  };

  const setUserPagesDisabled = (value: boolean) =>
    configManager.updateConfigs({ 'security:disableUserPages': value });

  beforeAll(async () => {
    await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    const User = mongoose.model<IUserHasId>('User');

    vi.spyOn(passport, 'initialize').mockReturnValue(passthrough);
    vi.spyOn(passport, 'session').mockReturnValue(passthrough);
    handleUpgrade = createUpgradeHandler({
      rolling: true,
      secret: 'yjs-upgrade-user-pages-secret',
      resave: false,
      saveUninitialized: false,
      cookie: { maxAge: 86400000 },
      genid: () => 'yjs-upgrade-user-pages-session',
    });

    await User.deleteMany({ username: { $in: [OWNER_NAME, OTHER_NAME] } });
    await Page.deleteMany({ path: { $in: [USER_PAGE_PATH, FORBIDDEN_PATH] } });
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

    // `/user` may already exist in this worker's database, often as an empty
    // parent another file left behind. Reuse it, made public until afterAll.
    const existingTop = await Page.findOne({ path: '/user' });
    if (existingTop != null) {
      ids.usersTop = String(existingTop._id);
      usersTopOriginal = {
        isEmpty: existingTop.isEmpty,
        grant: existingTop.grant,
      };
      await Page.updateOne(
        { _id: existingTop._id },
        { $set: { isEmpty: false, grant: PageGrant.GRANT_PUBLIC } },
      );
    } else {
      const top = await Page.create({
        path: '/user',
        grant: PageGrant.GRANT_PUBLIC,
        creator: owner._id,
      });
      ids.usersTop = String(top._id);
      usersTopCreatedHere = true;
    }

    // The editor's own public user page; the baseline is another user's
    // owner-only page.
    const [userPage, forbidden] = await Page.insertMany([
      {
        path: USER_PAGE_PATH,
        grant: PageGrant.GRANT_PUBLIC,
        creator: owner._id,
      },
      {
        path: FORBIDDEN_PATH,
        grant: PageGrant.GRANT_OWNER,
        grantedUsers: [other._id],
        creator: other._id,
      },
    ]);
    ids.userPage = String(userPage._id);
    ids.forbidden = String(forbidden._id);
  });

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    const ownPageIds = usersTopCreatedHere
      ? [ids.userPage, ids.forbidden, ids.usersTop]
      : [ids.userPage, ids.forbidden];
    await Page.deleteMany({ _id: { $in: ownPageIds } });
    if (usersTopOriginal != null) {
      await Page.updateOne({ _id: ids.usersTop }, { $set: usersTopOriginal });
    }
    await mongoose
      .model('User')
      .deleteMany({ _id: { $in: [owner._id, other._id] } });
  });

  it.each([
    ['/user itself', () => ids.usersTop],
    ['a page under /user', () => ids.userPage],
  ])('refuses %s exactly as it refuses a page the editor cannot view while the setting is on', async (_label, pageId) => {
    await setUserPagesDisabled(true);

    const userPageResult = await upgrade(pageId());
    const forbiddenResult = await upgrade(ids.forbidden);

    expect(forbiddenResult).toEqual({ authorized: false, statusCode: 403 });
    expect(userPageResult).toEqual(forbiddenResult);
  });

  it.each([
    ['/user itself', () => ids.usersTop],
    ['a page under /user', () => ids.userPage],
  ])('accepts %s again once the setting is turned back off', async (_label, pageId) => {
    await setUserPagesDisabled(true);
    await setUserPagesDisabled(false);

    expect(await upgrade(pageId())).toMatchObject({
      authorized: true,
      pageId: pageId(),
    });
  });
});
