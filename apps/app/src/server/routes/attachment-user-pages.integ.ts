/**
 * Adding and removing an attachment on a user page while
 * security:disableUserPages is toggled: POST /_api/v3/attachment (multipart
 * upload) and POST /_api/attachments.remove.
 *
 * The real handlers and the real attachment service (GridFS on the per-worker
 * test database) run; only accessTokenParser / login-required / add-activity
 * are stubbed (the apiv1 handler is mounted without the auth chain) and the
 * requester is injected as `req.user`. The requester owns the public user page
 * and uploaded its attachment, so only the setting can refuse them; the
 * baseline is another user's owner-only page outside /user, with an attachment
 * the requester uploaded before losing access.
 */

import { type IUserHasId, PageGrant } from '@growi/core';
import { ConfigSource } from '@growi/core/dist/interfaces';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose, { type HydratedDocument, Types } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import { AttachmentMethodType } from '~/interfaces/attachment';
import type Crowi from '~/server/crowi';
import { AttachmentType } from '~/server/interfaces/attachment';
import type { PageDocument, PageModel } from '~/server/models/page';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { prisma } from '~/utils/prisma';

import { routesFactory as attachmentApiFactory } from './attachment/api';

const passthrough = (_req: Request, _res: Response, next: NextFunction) =>
  next();

const addTestActivity = (_req: Request, res: Response, next: NextFunction) => {
  res.locals.activity = { _id: new Types.ObjectId().toString() };
  next();
};

vi.mock('~/server/middlewares/access-token-parser', () => ({
  accessTokenParser: () => passthrough,
}));
vi.mock('~/server/middlewares/login-required', () => ({
  default: () => passthrough,
}));
vi.mock('~/server/middlewares/add-activity', () => ({
  generateAddActivityMiddleware: () => addTestActivity,
}));

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const OWNER_NAME = `attachment-user-pages-owner-${WORKER_ID}`;
const OTHER_NAME = `attachment-user-pages-other-${WORKER_ID}`;
const USER_PAGE_PATH = `/user/${OWNER_NAME}/memo`;
const FORBIDDEN_PATH = `/attachment-user-pages-${WORKER_ID}/owner-only`;
const ATTACHMENT_NAME = `attachment-user-pages-${WORKER_ID}.txt`;

interface Target {
  readonly pageId: string;
  readonly path: string;
}

interface AttachmentWrite {
  readonly label: string;
  readonly send: (target: Target, attachmentId: string) => request.Test;
}

describe('attachment writes on a user page with security:disableUserPages', () => {
  let crowi: Crowi;
  let app: express.Application;
  let Page: PageModel;
  let owner: HydratedDocument<IUserHasId>;
  let other: HydratedDocument<IUserHasId>;
  let userPage: Target;
  let forbiddenPage: Target;
  let configsInDbBefore: {
    'security:disableUserPages': boolean | undefined;
    'app:fileUploadType': AttachmentMethodType | undefined;
  };

  const seedPage = async (
    path: string,
    grant: PageGrant,
    creator: HydratedDocument<IUserHasId>,
  ): Promise<Target> => {
    const page = await Page.create({
      path,
      grant,
      grantedUsers: grant === PageGrant.GRANT_OWNER ? [creator._id] : [],
      creator: creator._id,
      lastUpdateUser: creator._id,
      // The upload route serializes page.revision into its answer.
      revision: new Types.ObjectId(),
    });
    return { pageId: String(page._id), path };
  };

  /** A fresh attachment the requester uploaded to the page. */
  const seedAttachment = async (target: Target): Promise<string> => {
    await removeAttachmentsOf([target.pageId]);
    const attachment = await prisma.attachments.create({
      data: {
        pageId: target.pageId,
        creatorId: String(owner._id),
        fileName: `${new Types.ObjectId().toHexString()}.txt`,
        fileFormat: 'text/plain',
        fileSize: 4,
        originalName: ATTACHMENT_NAME,
        attachmentType: AttachmentType.WIKI_PAGE,
      },
    });
    return attachment.id;
  };

  const removeAttachmentsOf = async (pageIds: string[]): Promise<void> => {
    const attachments = await prisma.attachments.findMany({
      where: { pageId: { in: pageIds } },
      select: { id: true },
    });
    await Promise.all(
      attachments.map(({ id }) => crowi.attachmentService.removeAttachment(id)),
    );
  };

  const attachmentIdsOf = async (target: Target) =>
    (
      await prisma.attachments.findMany({
        where: { pageId: target.pageId },
        select: { id: true },
        orderBy: { id: 'asc' },
      })
    ).map(({ id }) => id);

  // Error messages name the page or attachment id; mask them so two answers can
  // be compared as a whole.
  const masked = (
    res: request.Response,
    target: Target,
    attachmentId: string,
  ) => ({
    status: res.status,
    body: JSON.parse(
      JSON.stringify(res.body)
        .replaceAll(target.pageId, '<id>')
        .replaceAll(attachmentId, '<id>'),
    ),
  });

  const ATTACHMENT_WRITES: ReadonlyArray<AttachmentWrite> = [
    {
      label: 'adding an attachment (POST /_api/v3/attachment)',
      send: (target) =>
        request(app)
          .post('/_api/v3/attachment')
          .field('page_id', target.pageId)
          .attach('file', Buffer.from('body'), ATTACHMENT_NAME),
    },
    {
      label: 'removing an attachment (POST /_api/attachments.remove)',
      send: (_target, attachmentId) =>
        request(app)
          .post('/_api/attachments.remove')
          .send({ attachment_id: attachmentId }),
    },
  ];

  const setUserPagesDisabled = (value: boolean) =>
    crowi.configManager.updateConfigs({ 'security:disableUserPages': value });

  const removeFixtures = async (): Promise<void> => {
    const pageIds = (
      await Page.find(
        { path: { $in: [USER_PAGE_PATH, FORBIDDEN_PATH] } },
        { _id: 1 },
      )
    ).map((page) => String(page._id));
    await removeAttachmentsOf(pageIds);
    await Page.deleteMany({ _id: { $in: pageIds } });
  };

  beforeAll(async () => {
    crowi = await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    const User = mongoose.model<IUserHasId>('User');

    configsInDbBefore = {
      'security:disableUserPages': crowi.configManager.getConfig(
        'security:disableUserPages',
        ConfigSource.db,
      ),
      'app:fileUploadType': crowi.configManager.getConfig(
        'app:fileUploadType',
        ConfigSource.db,
      ),
    };
    // Uploads go to GridFS on the per-worker test database.
    await crowi.configManager.updateConfig(
      'app:fileUploadType',
      AttachmentMethodType.gridfs,
    );
    await crowi.setUpFileUpload(true);

    await removeFixtures();
    await User.deleteMany({ username: { $in: [OWNER_NAME, OTHER_NAME] } });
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
    userPage = await seedPage(USER_PAGE_PATH, PageGrant.GRANT_PUBLIC, owner);
    forbiddenPage = await seedPage(
      FORBIDDEN_PATH,
      PageGrant.GRANT_OWNER,
      other,
    );

    vi.spyOn(crowi.events.activity, 'emit').mockReturnValue(true);

    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);

    app = express();
    app.use(express.json());
    app.use((req: Request & { user?: IUserHasId }, res, next) => {
      Object.assign(res, responseHelpers.response);
      res.locals.activity = { _id: new Types.ObjectId().toString() };
      req.user = owner;
      next();
    });

    const { setup: setupAttachmentRouter } = await import('./apiv3/attachment');
    app.use('/_api/v3/attachment', setupAttachmentRouter(crowi));
    app.post(
      '/_api/attachments.remove',
      attachmentApiFactory(crowi).api.remove,
    );
  });

  afterEach(async () => {
    await crowi.configManager.updateConfigs(
      {
        'security:disableUserPages':
          configsInDbBefore['security:disableUserPages'],
      },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    try {
      await removeFixtures();
      await mongoose
        .model('User')
        .deleteMany({ _id: { $in: [owner._id, other._id] } });
      await crowi.configManager.updateConfigs(configsInDbBefore, {
        removeIfUndefined: true,
      });
      await crowi.setUpFileUpload(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  describe.each(ATTACHMENT_WRITES)('$label', ({ send }) => {
    let userPageAttachmentId: string;
    let forbiddenPageAttachmentId: string;

    beforeEach(async () => {
      userPageAttachmentId = await seedAttachment(userPage);
      forbiddenPageAttachmentId = await seedAttachment(forbiddenPage);
    });

    it('answers the owner of the user page as it answers a page they cannot view, and changes no attachment, while the setting is on', async () => {
      await setUserPagesDisabled(true);

      const userPageAnswer = masked(
        await send(userPage, userPageAttachmentId),
        userPage,
        userPageAttachmentId,
      );
      const forbiddenAnswer = masked(
        await send(forbiddenPage, forbiddenPageAttachmentId),
        forbiddenPage,
        forbiddenPageAttachmentId,
      );

      expect(
        forbiddenAnswer.status >= 400 || forbiddenAnswer.body.ok === false,
      ).toBe(true);
      expect(userPageAnswer).toEqual(forbiddenAnswer);
      expect(JSON.stringify(userPageAnswer)).not.toContain(USER_PAGE_PATH);
      expect(await attachmentIdsOf(userPage)).toEqual([userPageAttachmentId]);
    });

    it('is carried out on the user page again once the setting is turned back off', async () => {
      await setUserPagesDisabled(true);
      await setUserPagesDisabled(false);

      const res = await send(userPage, userPageAttachmentId);

      expect(res.status).toBeLessThan(300);
      expect(res.body.ok).not.toBe(false);
      expect(await attachmentIdsOf(userPage)).not.toEqual([
        userPageAttachmentId,
      ]);
    });
  });
});
