/**
 * Share links to user pages while security:disableUserPages is on.
 *
 * The real certifySharedPage / certifySharedPageAttachmentMiddleware /
 * accessTokenParser / guest-allowed loginRequired and the real route handlers
 * run unmodified. The requester is a guest who may not read the wiki, so the
 * share-link flag is the only thing that can let a request through.
 */

import { Readable } from 'node:stream';
import type { IUser } from '@growi/core';
import { PageGrant } from '@growi/core';
import express from 'express';
import mongoose, { type HydratedDocument, type Model } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import { listCommentsRouteHandlersFactory } from '~/features/comment/server/routes/list';
import { AttachmentMethodType } from '~/interfaces/attachment';
import type Crowi from '~/server/crowi';
import { AttachmentType } from '~/server/interfaces/attachment';
import apiV1FormValidator from '~/server/middlewares/apiv1-form-validator';
import { setup as certifySharedPageFactory } from '~/server/middlewares/certify-shared-page';
import loginRequiredFactory from '~/server/middlewares/login-required';
import type { PageDocument, PageModel } from '~/server/models/page';
import { getPageByShareLinkHandlerFactory } from '~/server/routes/apiv3/page/get-page-by-share-link';
import { getPageInfoHandlerFactory } from '~/server/routes/apiv3/page/get-page-info';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { getRouterFactory as getAttachmentRouterFactory } from '~/server/routes/attachment';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const OWNER_NAME = `share-link-user-pages-owner-${WORKER_ID}`;
const SITE_URL = 'http://share-link-user-pages.example.com';

interface SharedTarget {
  readonly path: string;
  readonly comment: string;
  readonly revisionBody: string;
  readonly attachmentContent: string;
}

const USER_PAGE: SharedTarget = {
  path: `/user/${OWNER_NAME}/memo`,
  comment: `USER-PAGE-COMMENT-${WORKER_ID}`,
  revisionBody: `USER-PAGE-REVISION-${WORKER_ID}`,
  attachmentContent: `USER-PAGE-ATTACHMENT-${WORKER_ID}`,
};
const OTHER_PAGE: SharedTarget = {
  path: `/users/${OWNER_NAME}/memo`,
  comment: `OTHER-PAGE-COMMENT-${WORKER_ID}`,
  revisionBody: `OTHER-PAGE-REVISION-${WORKER_ID}`,
  attachmentContent: `OTHER-PAGE-ATTACHMENT-${WORKER_ID}`,
};

interface Seeded {
  readonly pageId: string;
  readonly shareLinkId: string;
  readonly attachmentId: string;
}

describe('Share links to user pages with security:disableUserPages', () => {
  let crowi: Crowi;
  let app: express.Application;
  let Page: PageModel;
  let User: Model<IUser>;
  let owner: HydratedDocument<IUser>;
  const seeded = new Map<SharedTarget, Seeded>();
  // A share link to the page outside /user that has already expired.
  let expiredShareLinkId: string;

  const seededOf = (target: SharedTarget): Seeded => {
    const found = seeded.get(target);
    if (found == null) {
      throw new Error(`${target.path} is not seeded`);
    }
    return found;
  };

  // Each entry requests one kind of page data through the target's share link
  // and answers whether the data came back.
  const READS: ReadonlyArray<
    readonly [string, (target: SharedTarget) => Promise<boolean>]
  > = [
    [
      'comments (apiv3)',
      async (target) => {
        const { pageId, shareLinkId } = seededOf(target);
        const res = await request(app)
          .get('/_api/v3/comments')
          .query({ pageId, shareLinkId });
        return (
          res.status === 200 &&
          res.body.comments.some(
            (c: { comment: string }) => c.comment === target.comment,
          )
        );
      },
    ],
    [
      'comments (apiv1 comments.get)',
      async (target) => {
        const { pageId, shareLinkId } = seededOf(target);
        const res = await request(app)
          .get('/_api/comments.get')
          .query({ page_id: pageId, shareLinkId });
        return (
          res.body.ok === true &&
          res.body.comments.some(
            (c: { comment: string }) => c.comment === target.comment,
          )
        );
      },
    ],
    [
      'attachment',
      async (target) => {
        const { attachmentId, shareLinkId } = seededOf(target);
        const res = await request(app)
          .get(`/attachment/${attachmentId}`)
          .set('Referer', `${SITE_URL}/share/${shareLinkId}`);
        return res.status === 200 && res.text === target.attachmentContent;
      },
    ],
    [
      'revisions',
      async (target) => {
        const { pageId, shareLinkId } = seededOf(target);
        const res = await request(app)
          .get('/_api/v3/revisions/list')
          .query({ pageId, shareLinkId });
        return (
          res.status === 200 &&
          res.body.revisions.some(
            (r: { body: string }) => r.body === target.revisionBody,
          )
        );
      },
    ],
    [
      'page (apiv3 /page/shared)',
      async (target) => {
        const { pageId, shareLinkId } = seededOf(target);
        const res = await request(app)
          .get('/_api/v3/page/shared')
          .query({ pageId, shareLinkId });
        return res.status === 200 && res.body.page?.path === target.path;
      },
    ],
    [
      'page info',
      async (target) => {
        const { pageId, shareLinkId } = seededOf(target);
        const res = await request(app)
          .get('/_api/v3/page/info')
          .query({ pageId, shareLinkId });
        return res.status === 200 && res.body.isNotFound === false;
      },
    ],
  ];

  const setUserPagesDisabled = (disabled: boolean) =>
    configManager.updateConfigs({ 'security:disableUserPages': disabled });

  beforeAll(async () => {
    crowi = await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    User = mongoose.model<IUser>('User');

    await configManager.updateConfigs({
      'app:siteUrl': SITE_URL,
      'app:fileUploadType': AttachmentMethodType.gridfs,
    });
    await crowi.setUpFileUpload(true);

    await User.deleteMany({ username: OWNER_NAME });
    owner = await User.create({
      name: OWNER_NAME,
      username: OWNER_NAME,
      email: `${OWNER_NAME}@example.com`,
    });

    await Page.deleteMany({ path: { $in: [USER_PAGE.path, OTHER_PAGE.path] } });
    const seedTarget = async (target: SharedTarget): Promise<void> => {
      const page = await Page.create({
        path: target.path,
        grant: PageGrant.GRANT_PUBLIC,
        creator: owner._id,
        lastUpdateUser: owner._id,
      });
      const pageId = String(page._id);

      const revision = await prisma.revisions.create({
        data: {
          pageId,
          body: target.revisionBody,
          format: 'markdown',
          authorId: String(owner._id),
        },
      });
      await Page.updateOne(
        { _id: page._id },
        { $set: { revision: revision.id } },
      );
      await prisma.comments.create({
        data: {
          pageId,
          creatorId: String(owner._id),
          comment: target.comment,
          isInline: false,
        },
      });
      const attachment = await prisma.attachments.create({
        data: {
          pageId,
          creatorId: String(owner._id),
          fileName: `share-link-user-pages-${new mongoose.Types.ObjectId().toHexString()}.txt`,
          fileFormat: 'text/plain',
          fileSize: Buffer.byteLength(target.attachmentContent),
          originalName: 'memo.txt',
          attachmentType: AttachmentType.WIKI_PAGE,
        },
      });
      await crowi.fileUploadService.uploadAttachment(
        Readable.from(Buffer.from(target.attachmentContent)),
        attachment,
      );
      const shareLink = await prisma.sharelinks.create({
        data: { relatedPageId: pageId },
      });

      seeded.set(target, {
        pageId,
        shareLinkId: shareLink.id,
        attachmentId: attachment.id,
      });
    };
    await Promise.all([USER_PAGE, OTHER_PAGE].map(seedTarget));
    expiredShareLinkId = (
      await prisma.sharelinks.create({
        data: {
          relatedPageId: seededOf(OTHER_PAGE).pageId,
          expiredAt: new Date(Date.now() - 1000 * 60 * 60 * 24),
        },
      })
    ).id;

    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);

    app = express();
    app.use(express.json());
    app.use((_req, res, next) => {
      Object.assign(res, responseHelpers.response);
      next();
    });
    // Mounted with app.use so req.baseUrl matches /_api/..., which makes
    // loginRequired answer 403 instead of redirecting to /login.
    app.use('/_api/v3/comments', listCommentsRouteHandlersFactory(crowi));
    app.use('/_api/v3/page/info', getPageInfoHandlerFactory(crowi));
    app.get('/_api/v3/page/shared', ...getPageByShareLinkHandlerFactory(crowi));
    const { setup: setupRevisions } = await import(
      '~/server/routes/apiv3/revisions'
    );
    app.use('/_api/v3/revisions', setupRevisions(crowi));
    app.use('/attachment', getAttachmentRouterFactory(crowi));

    // The deprecated apiv1 route, wired as in routes/index.js.
    const { setup: setupComment } = await import('~/server/routes/comment');
    const legacyComment = setupComment(crowi, {});
    app.use(
      '/_api/comments.get',
      legacyComment.api.validators.get(),
      apiV1FormValidator,
      certifySharedPageFactory(crowi),
      loginRequiredFactory(crowi, true),
      legacyComment.api.get,
    );
  }, 120_000);

  beforeEach(() => {
    vi.spyOn(crowi.aclService, 'isGuestAllowedToRead').mockReturnValue(false);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    const all = [...seeded.values()];
    const pageIds = all.map((s) => s.pageId);
    await Promise.all(
      all.map((s) => crowi.attachmentService.removeAttachment(s.attachmentId)),
    );
    await prisma.sharelinks.deleteMany({
      where: { relatedPageId: { in: pageIds } },
    });
    await prisma.comments.deleteMany({ where: { pageId: { in: pageIds } } });
    await prisma.revisions.deleteMany({ where: { pageId: { in: pageIds } } });
    await Page.deleteMany({ _id: { $in: pageIds } });
    await User.deleteMany({ _id: owner._id });
    await configManager.updateConfigs(
      { 'app:siteUrl': undefined, 'app:fileUploadType': undefined },
      { removeIfUndefined: true },
    );
  }, 30_000);

  describe.each(READS)('%s', (_name, isReturned) => {
    it('is not returned through a user page share link while the setting is on', async () => {
      await setUserPagesDisabled(true);

      expect(await isReturned(USER_PAGE)).toBe(false);
    });

    it('is still returned through a share link to a page outside /user while the setting is on', async () => {
      await setUserPagesDisabled(true);

      expect(await isReturned(OTHER_PAGE)).toBe(true);
    });

    it('is returned through a user page share link while the setting is off', async () => {
      await setUserPagesDisabled(false);

      expect(await isReturned(USER_PAGE)).toBe(true);
    });
  });

  it('answers GET /page/shared through a user page share link exactly as through an expired link while the setting is on', async () => {
    await setUserPagesDisabled(true);
    const viaUserPageLink = seededOf(USER_PAGE);
    const otherPageId = seededOf(OTHER_PAGE).pageId;

    const userPageRes = await request(app).get('/_api/v3/page/shared').query({
      pageId: viaUserPageLink.pageId,
      shareLinkId: viaUserPageLink.shareLinkId,
    });
    const expiredRes = await request(app)
      .get('/_api/v3/page/shared')
      .query({ pageId: otherPageId, shareLinkId: expiredShareLinkId });

    expect(expiredRes.status).toBe(404);
    expect(expiredRes.body.errors).toEqual([
      expect.objectContaining({ code: 'share-link-invalid' }),
    ]);
    expect(userPageRes.status).toBe(expiredRes.status);
    expect(userPageRes.body).toEqual(expiredRes.body);
  });
});
