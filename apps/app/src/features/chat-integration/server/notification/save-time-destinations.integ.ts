import { EventEmitter } from 'node:events';
import type { IUserHasId } from '@growi/core';
import type { Request, RequestHandler, Response } from 'express';
import express from 'express';
import type { HydratedDocument } from 'mongoose';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import { createPageHandlersFactory } from '~/server/routes/apiv3/page/create-page';
import { updatePageHandlersFactory } from '~/server/routes/apiv3/page/update-page';
import { setup as setupComment } from '~/server/routes/comment';
import { configManager } from '~/server/service/config-manager';
import type { GlobalNotificationService } from '~/server/service/global-notification';
import { UserNotificationService } from '~/server/service/user-notification';
import { prisma } from '~/utils/prisma';

import { ChatOutboxRow } from '../outbox/models/chat-outbox';

const PREFIX = '/save-time-destinations-integ';
const USERNAME = 'saveTimeDestinationsUser';
const RELATION_ID = 'rel-save-time-destinations-integ';

const destination = {
  relationId: RELATION_ID,
  platform: 'slack',
  channelId: 'C0SAVETIME',
};

// A mongoose user document does not survive being wrapped in a mock proxy.
const asRequest = (stub: Record<string, unknown>) => stub as unknown as Request;

describe('chat destinations picked at save time', () => {
  let crowi: Crowi;
  let Page: PageModel;
  let user: HydratedDocument<IUserHasId>;
  let page: HydratedDocument<PageDocument>;
  let restoreServices: () => void = () => {};
  let seq = 0;

  const runLastHandler = async (
    handlers: RequestHandler[],
    method: string,
    body: Record<string, unknown>,
  ): Promise<void> => {
    const res = mock<ApiV3Response>({
      locals: { activity: { _id: new Types.ObjectId().toString() } },
      apiv3: vi.fn(),
      apiv3Err: vi.fn(),
    });
    await handlers[handlers.length - 1](
      asRequest({ method, user, body }),
      res,
      () => {},
    );
    expect(res.apiv3Err).not.toHaveBeenCalled();
  };

  const createPage = (extra: Record<string, unknown>) => {
    seq += 1;
    return runLastHandler(createPageHandlersFactory(crowi), 'POST', {
      path: `${PREFIX}/created-${seq}`,
      body: 'created body',
      ...extra,
    });
  };

  const updatePage = (extra: Record<string, unknown>) =>
    runLastHandler(updatePageHandlersFactory(crowi), 'PUT', {
      pageId: page._id.toString(),
      revisionId: page.revision?.toString(),
      body: 'updated body',
      origin: 'editor',
      ...extra,
    });

  const addComment = async (extra: Record<string, unknown>) => {
    const app = express();
    app.use(express.json());
    app.post('/comments.add', (req, res: Response) => {
      Object.assign(req, { user });
      res.locals.activity = { _id: new Types.ObjectId().toString() };
      return setupComment(crowi, {}).api.add(req, res);
    });
    const res = await request(app)
      .post('/comments.add')
      .send({
        commentForm: {
          page_id: page._id.toString(),
          revision_id: page.revision?.toString(),
          comment: 'a comment body',
        },
        slackNotificationForm: extra,
      });
    expect(res.body.ok).toBe(true);
  };

  const findRows = () => ChatOutboxRow.find({ relationId: RELATION_ID }).lean();

  beforeAll(async () => {
    crowi = await getInstance();
    crowi.setupCommentService();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    await configManager.updateConfigs({
      'app:isV5Compatible': true,
      'app:siteUrl': 'https://growi.example.com',
    });

    const root =
      (await Page.findOne({ path: '/' })) ??
      (await Page.create({ path: '/', grant: Page.GRANT_PUBLIC }));
    await Page.create({
      path: PREFIX,
      grant: Page.GRANT_PUBLIC,
      parent: root._id,
      isEmpty: false,
    });
    user = await mongoose.model<IUserHasId>('User').create({
      name: USERNAME,
      username: USERNAME,
      email: `${USERNAME}@example.com`,
    });
  }, 120_000);

  beforeEach(async () => {
    const originals = {
      global: crowi.globalNotificationService,
      user: crowi.userNotificationService,
      activity: crowi.events.activity,
    };
    restoreServices = () => {
      crowi.globalNotificationService = originals.global;
      crowi.userNotificationService = originals.user;
      crowi.events.activity = originals.activity;
    };
    const globalNotificationService = mock<GlobalNotificationService>();
    globalNotificationService.fire.mockResolvedValue();
    crowi.globalNotificationService = globalNotificationService;
    crowi.userNotificationService = new UserNotificationService(crowi);
    crowi.events.activity = new EventEmitter();

    seq += 1;
    const created = await crowi.pageService.create(
      `${PREFIX}/existing-${seq}`,
      'original body',
      user,
      {},
    );
    const found = await Page.findById(created._id);
    if (found == null) {
      throw new Error('the fixture page was not created');
    }
    page = found;
  });

  afterEach(async () => {
    restoreServices();
    await ChatOutboxRow.deleteMany({ relationId: RELATION_ID });
  });

  afterAll(async () => {
    const pages = await Page.find({ path: new RegExp(`^${PREFIX}(/|$)`) });
    const pageIds = pages.map((p) => p._id.toString());
    await prisma.comments.deleteMany({ where: { pageId: { in: pageIds } } });
    await prisma.revisions.deleteMany({ where: { pageId: { in: pageIds } } });
    await Page.deleteMany({ _id: { $in: pageIds } });
    await mongoose.model('User').deleteMany({ username: USERNAME });
    await configManager.updateConfigs(
      { 'app:siteUrl': undefined },
      { removeIfUndefined: true },
    );
  });

  it.each([
    ['creating a page', createPage, 'created body'],
    ['updating a page', updatePage, 'updated body'],
    ['adding a comment', addComment, 'a comment body'],
  ])('queues a message for the picked channel when %s without Slack notification', async (_label, save, expectedText) => {
    await save({
      isSlackEnabled: false,
      chatIntegrationDestinations: [destination],
    });

    // The notifications run after the response without being awaited.
    await vi.waitFor(async () => {
      expect(await findRows()).toHaveLength(1);
    });
    const [row] = await findRows();
    expect(row.targets).toEqual([
      { platform: destination.platform, channelId: destination.channelId },
    ]);
    expect(row.markdown).toContain(expectedText);
  });
});
