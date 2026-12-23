/**
 * Posting, editing and deleting a comment on a user page while
 * security:disableUserPages is toggled: the apiv1 comments.add /
 * comments.update / comments.remove and the apiv3 inline comment edit /
 * delete. (Posting an inline comment is covered by
 * features/comment/server/routes/user-pages.integ.ts.)
 *
 * The real handlers run against the real Page model, Prisma and comment
 * service; only accessTokenParser / login-required are stubbed (the apiv1
 * handlers are mounted without the auth chain) and the requester is injected
 * as `req.user`. The requester owns the public user page and wrote its
 * comments, so only the setting can refuse them; the baseline is another
 * user's owner-only page outside /user, with comments the requester wrote
 * before losing access.
 */

import { type IUserHasId, PageGrant } from '@growi/core';
import { ConfigSource } from '@growi/core/dist/interfaces';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose, { type HydratedDocument, Types } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import { deleteInlineCommentRouteHandlersFactory } from '~/features/inline-comment/server/routes/delete';
import { updateInlineCommentRouteHandlersFactory } from '~/features/inline-comment/server/routes/update';
import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { prisma } from '~/utils/prisma';

import { setup as setupComment } from './comment';

const passthrough = (_req: Request, _res: Response, next: NextFunction) =>
  next();

vi.mock('~/server/middlewares/access-token-parser', () => ({
  accessTokenParser: () => passthrough,
}));
vi.mock('~/server/middlewares/login-required', () => ({
  default: () => passthrough,
}));

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const OWNER_NAME = `comment-writes-user-pages-owner-${WORKER_ID}`;
const OTHER_NAME = `comment-writes-user-pages-other-${WORKER_ID}`;
const USER_PAGE_PATH = `/user/${OWNER_NAME}/memo`;
const FORBIDDEN_PATH = `/comment-writes-user-pages-${WORKER_ID}/owner-only`;
const ORIGINAL_COMMENT = 'original comment';

interface Target {
  readonly pageId: string;
  readonly revisionId: string;
  readonly path: string;
}

interface Comments {
  readonly commentId: string;
  readonly inlineCommentId: string;
}

interface CommentWrite {
  readonly label: string;
  readonly send: (target: Target, comments: Comments) => request.Test;
}

describe('comment writes on a user page with security:disableUserPages', () => {
  let crowi: Crowi;
  let app: express.Application;
  let Page: PageModel;
  let owner: HydratedDocument<IUserHasId>;
  let other: HydratedDocument<IUserHasId>;
  let userPage: Target;
  let forbiddenPage: Target;
  let disableUserPagesInDbBefore: boolean | undefined;

  const seedPage = async (
    path: string,
    grant: PageGrant,
    creator: HydratedDocument<IUserHasId>,
  ): Promise<Target> => {
    const revisionId = new Types.ObjectId().toString();
    const page = await Page.create({
      path,
      grant,
      grantedUsers: grant === PageGrant.GRANT_OWNER ? [creator._id] : [],
      creator: creator._id,
      lastUpdateUser: creator._id,
      revision: revisionId,
    });
    const pageId = String(page._id);
    await prisma.revisions.create({
      data: {
        id: revisionId,
        pageId,
        body: 'quoted text',
        format: 'markdown',
        authorId: String(creator._id),
      },
    });
    return { pageId, revisionId, path };
  };

  /** A fresh comment and inline comment by the requester on the page. */
  const seedComments = async (target: Target): Promise<Comments> => {
    await prisma.comments.deleteMany({ where: { pageId: target.pageId } });
    const comment = await prisma.comments.create({
      data: {
        pageId: target.pageId,
        revisionId: target.revisionId,
        creatorId: String(owner._id),
        comment: ORIGINAL_COMMENT,
      },
    });
    const inlineComment = await prisma.comments.create({
      data: {
        pageId: target.pageId,
        creatorId: String(owner._id),
        comment: ORIGINAL_COMMENT,
        isInline: true,
        quote: 'quoted',
        prefix: '',
        suffix: '',
        approxOffset: 0,
        anchorOriginRevisionId: target.revisionId,
      },
    });
    return { commentId: comment.id, inlineCommentId: inlineComment.id };
  };

  const commentsOf = async (target: Target) =>
    (
      await prisma.comments.findMany({
        where: { pageId: target.pageId },
        select: { id: true, comment: true },
        orderBy: { id: 'asc' },
      })
    ).map(({ id, comment }) => ({ id, comment }));

  // Error messages may name the requested ids; mask them so two answers can be
  // compared as a whole.
  const masked = (
    res: request.Response,
    target: Target,
    comments: Comments,
  ) => ({
    status: res.status,
    body: JSON.parse(
      [
        target.pageId,
        target.revisionId,
        comments.commentId,
        comments.inlineCommentId,
      ].reduce(
        (json, id) => json.replaceAll(id, '<id>'),
        JSON.stringify(res.body),
      ),
    ),
  });

  const COMMENT_WRITES: ReadonlyArray<CommentWrite> = [
    {
      label: 'posting a comment (POST /_api/comments.add)',
      send: (target) =>
        request(app)
          .post('/_api/comments.add')
          .send({
            commentForm: {
              page_id: target.pageId,
              revision_id: target.revisionId,
              comment: 'a new comment',
              comment_position: -1,
              is_markdown: true,
              replyTo: '',
            },
          }),
    },
    {
      label: 'editing a comment (POST /_api/comments.update)',
      send: (target, comments) =>
        request(app)
          .post('/_api/comments.update')
          .send({
            commentForm: {
              comment: 'an edited comment',
              comment_id: comments.commentId,
              revision_id: target.revisionId,
            },
          }),
    },
    {
      label: 'deleting a comment (POST /_api/comments.remove)',
      send: (_target, comments) =>
        request(app)
          .post('/_api/comments.remove')
          .send({ comment_id: comments.commentId }),
    },
    {
      label: 'editing an inline comment (PUT /_api/v3/inline-comments/:id)',
      send: (_target, comments) =>
        request(app)
          .put(`/_api/v3/inline-comments/${comments.inlineCommentId}`)
          .send({ comment: 'an edited inline comment' }),
    },
    {
      label: 'deleting an inline comment (DELETE /_api/v3/inline-comments/:id)',
      send: (_target, comments) =>
        request(app).delete(
          `/_api/v3/inline-comments/${comments.inlineCommentId}`,
        ),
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
    await prisma.comments.deleteMany({ where: { pageId: { in: pageIds } } });
    await prisma.revisions.deleteMany({ where: { pageId: { in: pageIds } } });
    await Page.deleteMany({ _id: { $in: pageIds } });
  };

  beforeAll(async () => {
    crowi = await getInstance();
    crowi.setupCommentService();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    const User = mongoose.model<IUserHasId>('User');

    disableUserPagesInDbBefore = crowi.configManager.getConfig(
      'security:disableUserPages',
      ConfigSource.db,
    );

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

    const comment = setupComment(crowi, {});
    app.post(
      '/_api/comments.add',
      ...comment.api.validators.add(),
      comment.api.add,
    );
    app.post(
      '/_api/comments.update',
      ...comment.api.validators.add(),
      comment.api.update,
    );
    app.post('/_api/comments.remove', comment.api.remove);
    const inlineCommentsRouter = express.Router();
    inlineCommentsRouter.put(
      '/:id',
      updateInlineCommentRouteHandlersFactory(crowi),
    );
    inlineCommentsRouter.delete(
      '/:id',
      deleteInlineCommentRouteHandlersFactory(crowi),
    );
    app.use('/_api/v3/inline-comments', inlineCommentsRouter);
  });

  afterEach(async () => {
    await crowi.configManager.updateConfigs(
      { 'security:disableUserPages': disableUserPagesInDbBefore },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    try {
      await removeFixtures();
      await mongoose
        .model('User')
        .deleteMany({ _id: { $in: [owner._id, other._id] } });
    } finally {
      vi.restoreAllMocks();
    }
  });

  describe.each(COMMENT_WRITES)('$label', ({ send }) => {
    let userPageComments: Comments;
    let forbiddenPageComments: Comments;

    beforeEach(async () => {
      userPageComments = await seedComments(userPage);
      forbiddenPageComments = await seedComments(forbiddenPage);
    });

    it('answers the owner of the user page as it answers a page they cannot view, and changes no comment, while the setting is on', async () => {
      await setUserPagesDisabled(true);
      const userPageCommentsBefore = await commentsOf(userPage);

      const userPageAnswer = masked(
        await send(userPage, userPageComments),
        userPage,
        userPageComments,
      );
      const forbiddenAnswer = masked(
        await send(forbiddenPage, forbiddenPageComments),
        forbiddenPage,
        forbiddenPageComments,
      );

      expect(
        forbiddenAnswer.status >= 400 || forbiddenAnswer.body.ok === false,
      ).toBe(true);
      expect(userPageAnswer).toEqual(forbiddenAnswer);
      expect(JSON.stringify(userPageAnswer)).not.toContain(ORIGINAL_COMMENT);
      expect(await commentsOf(userPage)).toEqual(userPageCommentsBefore);
    });

    it('is carried out on the user page again once the setting is turned back off', async () => {
      await setUserPagesDisabled(true);
      await setUserPagesDisabled(false);
      const userPageCommentsBefore = await commentsOf(userPage);

      const res = await send(userPage, userPageComments);

      expect(res.status).toBeLessThan(300);
      expect(res.body.ok).not.toBe(false);
      expect(await commentsOf(userPage)).not.toEqual(userPageCommentsBefore);
    });
  });
});
