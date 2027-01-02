/**
 * Contract: every inline-comment operation leaves an activity that the audit
 * log finds when it is filtered by the operator's name.
 */

import { type IUserHasId, PageGrant } from '@growi/core';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose, { type HydratedDocument, Types } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import { SupportedAction } from '~/interfaces/activity';
import { buildActivityListWhere } from '~/server/routes/apiv3/build-activity-list-where';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { prisma } from '~/utils/prisma';

import { createInlineCommentRouteHandlersFactory } from './create';
import { createInlineCommentReplyRouteHandlersFactory } from './create-reply';
import { deleteInlineCommentRouteHandlersFactory } from './delete';
import { deleteInlineCommentReplyRouteHandlersFactory } from './delete-reply';
import { resolveInlineCommentRouteHandlersFactory } from './resolve';
import { updateInlineCommentRouteHandlersFactory } from './update';
import { updateInlineCommentReplyRouteHandlersFactory } from './update-reply';

vi.mock('~/server/middlewares/access-token-parser', () => ({
  accessTokenParser:
    () => (_req: Request, _res: Response, next: NextFunction) =>
      next(),
}));

vi.mock('~/server/middlewares/login-required', () => ({
  default: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));

const PAGE_PATH = '/inline-comment-activity-username-integ';
const USERNAME = 'inline-comment-activity-username-integ';
const PREFIX = '/_api/v3/inline-comments';

describe('activities of inline-comment operations', () => {
  let app: express.Application;
  let operator: HydratedDocument<IUserHasId>;
  let pageId: string;

  beforeAll(async () => {
    const crowi = await getInstance();
    crowi.setupCommentService();

    const User = mongoose.model<IUserHasId>('User');
    await User.deleteMany({ username: USERNAME });
    operator = await User.create({
      name: USERNAME,
      username: USERNAME,
      email: `${USERNAME}@example.com`,
    });
    const page = await crowi.models.Page.create({
      path: PAGE_PATH,
      grant: PageGrant.GRANT_PUBLIC,
      creator: operator._id,
      lastUpdateUser: operator._id,
      revision: new Types.ObjectId(),
    });
    pageId = String(page._id);

    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);

    const router = express.Router();
    router.post('/', createInlineCommentRouteHandlersFactory(crowi));
    router.post(
      '/:id/replies',
      createInlineCommentReplyRouteHandlersFactory(crowi),
    );
    router.put('/:id/resolve', resolveInlineCommentRouteHandlersFactory(crowi));
    router.put('/:id', updateInlineCommentRouteHandlersFactory(crowi));
    router.put(
      '/replies/:id',
      updateInlineCommentReplyRouteHandlersFactory(crowi),
    );
    router.delete('/:id', deleteInlineCommentRouteHandlersFactory(crowi));
    router.delete(
      '/replies/:id',
      deleteInlineCommentReplyRouteHandlersFactory(crowi),
    );

    app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      Object.assign(res, responseHelpers.response);
      Object.assign(req, { user: operator });
      next();
    });
    app.use(PREFIX, router);
  });

  afterAll(async () => {
    await prisma.activities.deleteMany({ where: { target: pageId } });
    await prisma.comments.deleteMany({ where: { pageId } });
    await mongoose.model('Page').deleteMany({ path: PAGE_PATH });
    await mongoose.model('User').deleteMany({ username: USERNAME });
  });

  it('are all found by the name of the operator', async () => {
    const created = await request(app)
      .post(PREFIX)
      .send({
        pageId,
        anchorOriginRevisionId: String(new Types.ObjectId()),
        comment: 'origin',
        anchor: { quote: 'q', prefix: '', suffix: '', approxOffset: 0 },
      })
      .expect(201);
    const commentId: string = created.body.inlineComment.id;
    const replied = await request(app)
      .post(`${PREFIX}/${commentId}/replies`)
      .send({ comment: 'reply' })
      .expect(201);
    const replyId: string = replied.body.inlineCommentReply.id;

    await request(app)
      .put(`${PREFIX}/${commentId}/resolve`)
      .send({ resolved: true })
      .expect(200);
    await request(app)
      .put(`${PREFIX}/${commentId}/resolve`)
      .send({ resolved: false })
      .expect(200);
    await request(app)
      .put(`${PREFIX}/${commentId}`)
      .send({ comment: 'edited origin' })
      .expect(200);
    await request(app)
      .put(`${PREFIX}/replies/${replyId}`)
      .send({ comment: 'edited reply' })
      .expect(200);
    await request(app).delete(`${PREFIX}/replies/${replyId}`).expect(200);
    await request(app).delete(`${PREFIX}/${commentId}`).expect(200);

    const found = await prisma.activities.findMany({
      where: buildActivityListWhere({
        usernames: [USERNAME],
        actions: undefined,
        startDate: undefined,
        endDate: undefined,
      }),
    });
    expect(found.map((activity) => activity.action).sort()).toEqual(
      [
        SupportedAction.ACTION_INLINE_COMMENT_CREATE,
        SupportedAction.ACTION_INLINE_COMMENT_REPLY,
        SupportedAction.ACTION_INLINE_COMMENT_RESOLVE,
        SupportedAction.ACTION_INLINE_COMMENT_UNRESOLVE,
        SupportedAction.ACTION_INLINE_COMMENT_UPDATE,
        SupportedAction.ACTION_INLINE_COMMENT_REPLY_UPDATE,
        SupportedAction.ACTION_INLINE_COMMENT_REPLY_DELETE,
        SupportedAction.ACTION_INLINE_COMMENT_DELETE,
      ].sort(),
    );
    expect(found.every((a) => a.userId === String(operator._id))).toBe(true);
  });
});
