/**
 * The OGP image of a user page while security:disableUserPages is toggled.
 *
 * The real pageIdRequired / ogpValidator / renderOgp run against the real Page
 * model, with GridFS as the file upload backend. The external OGP service
 * (`app:ogpUri`) is an in-process HTTP server, and guest read, which the
 * validator requires, is stubbed on the way sibling tests stub the guest ACL.
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PageGrant } from '@growi/core';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import { AttachmentMethodType } from '~/interfaces/attachment';

import type Crowi from '../crowi';
import type { PageDocument, PageModel } from '../models/page';
import { configManager } from '../service/config-manager';
import { setup } from './ogp';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const USER_PAGE_PATH = `/user/ogp-integ-${WORKER_ID}/memo`;
const OTHER_PAGE_PATH = `/ogp-integ-${WORKER_ID}/owner-only`;
const OGP_IMAGE = 'OGP-IMAGE-BYTES';

describe('GET /ogp/:pageId for a user page with security:disableUserPages', () => {
  let crowi: Crowi;
  let app: express.Application;
  let Page: PageModel;
  let ogpServer: http.Server;
  let userPageId: string;
  let ownerOnlyPageId: string;

  const answerOf = async (pageId: string) => {
    const res = await request(app).get(`/ogp/${pageId}`);
    return { status: res.status, text: res.text };
  };

  const setUserPagesDisabled = (value: boolean) =>
    configManager.updateConfigs({ 'security:disableUserPages': value });

  beforeAll(async () => {
    crowi = await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');

    ogpServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end(OGP_IMAGE);
    });
    await new Promise<void>((resolve) => {
      ogpServer.listen(0, '127.0.0.1', resolve);
    });
    const { port } = ogpServer.address() as AddressInfo;
    await configManager.updateConfigs({
      'app:ogpUri': `http://127.0.0.1:${port}`,
      'app:fileUploadType': AttachmentMethodType.gridfs,
    });
    await crowi.setUpFileUpload(true);

    // No creator, so renderOgp uses the default user image and does not
    // fetch one. The user page is public; the baseline is an owner-only page,
    // which the validator never serves.
    await Page.deleteMany({ path: { $in: [USER_PAGE_PATH, OTHER_PAGE_PATH] } });
    const userPage = await Page.create({
      path: USER_PAGE_PATH,
      grant: PageGrant.GRANT_PUBLIC,
    });
    const ownerOnlyPage = await Page.create({
      path: OTHER_PAGE_PATH,
      grant: PageGrant.GRANT_OWNER,
      grantedUsers: [new mongoose.Types.ObjectId()],
    });
    userPageId = String(userPage._id);
    ownerOnlyPageId = String(ownerOnlyPage._id);

    const ogp = setup(crowi);
    app = express();
    app.use(express.json());
    app.get(
      '/ogp/:pageId([0-9a-z]{0,})',
      ogp.pageIdRequired,
      ogp.ogpValidator,
      ogp.renderOgp,
    );
  });

  beforeEach(() => {
    vi.spyOn(crowi.aclService, 'isGuestAllowedToRead').mockReturnValue(true);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await Page.deleteMany({ _id: { $in: [userPageId, ownerOnlyPageId] } });
    await configManager.updateConfigs(
      { 'app:ogpUri': undefined, 'app:fileUploadType': undefined },
      { removeIfUndefined: true },
    );
    await crowi.setUpFileUpload(true);
    await new Promise<void>((resolve) => {
      ogpServer.close(() => resolve());
    });
  });

  it('answers a user page exactly as it answers a page it may not show while the setting is on', async () => {
    await setUserPagesDisabled(true);

    const userPageAnswer = await answerOf(userPageId);
    const ownerOnlyAnswer = await answerOf(ownerOnlyPageId);

    expect(ownerOnlyAnswer.status).toBe(400);
    expect(userPageAnswer).toEqual(ownerOnlyAnswer);
  });

  it('renders the image of the user page again once the setting is turned back off', async () => {
    await setUserPagesDisabled(true);
    await setUserPagesDisabled(false);

    const res = await request(app).get(`/ogp/${userPageId}`);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.body.toString()).toBe(OGP_IMAGE);
  });
});
