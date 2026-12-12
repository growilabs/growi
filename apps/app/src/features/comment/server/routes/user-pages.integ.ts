/**
 * Inline comments and comment reactions on a user page while
 * security:disableUserPages is toggled: reading the inline comment (comment
 * list), adding an inline comment, and reacting to a comment.
 *
 * The real route handlers run against the real Page model and Prisma; only
 * accessTokenParser / login-required are stubbed to a passthrough and the
 * requester is injected as `req.user`, the way the sibling route tests do.
 * The requester owns the public user page, so only the setting can hide it;
 * the baseline is another user's owner-only page.
 */

import { type IUserHasId, PageGrant } from '@growi/core';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose, { type HydratedDocument } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import { updateCommentReactionRouteHandlersFactory } from '~/features/comment-reaction/server/routes/update';
import { createInlineCommentRouteHandlersFactory } from '~/features/inline-comment/server/routes/create';
import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import { listCommentsRouteHandlersFactory } from './list';

const passthrough = (_req: Request, _res: Response, next: NextFunction) =>
  next();

vi.mock('~/server/middlewares/access-token-parser', () => ({
  accessTokenParser: () => passthrough,
}));
vi.mock('~/server/middlewares/login-required', () => ({
  default: () => passthrough,
}));

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const OWNER_NAME = `comment-user-pages-owner-${WORKER_ID}`;
const OTHER_NAME = `comment-user-pages-other-${WORKER_ID}`;
const USER_PAGE_PATH = `/user/${OWNER_NAME}/memo`;
const FORBIDDEN_PATH = `/comment-user-pages-${WORKER_ID}/owner-only`;
const USER_PAGE_INLINE_COMMENT = `USER-PAGE-INLINE-COMMENT-${WORKER_ID}`;

interface Target {
  readonly pageId: string;
  readonly revisionId: string;
  readonly inlineCommentId: string;
}

describe('inline comments and reactions on a user page with security:disableUserPages', () => {
  let crowi: Crowi;
  let app: express.Application;
  let Page: PageModel;
  let owner: HydratedDocument<IUserHasId>;
  let other: HydratedDocument<IUserHasId>;
  let userPage: Target;
  let forbiddenPage: Target;

  const seedPage = async (
    path: string,
    grant: PageGrant,
    creator: HydratedDocument<IUserHasId>,
    inlineComment: string,
  ): Promise<Target> => {
    // isEmpty: constructBasicPageInfo() only dereferences page.revision for
    // non-empty pages, and these fixtures need no page body.
    const page = await Page.create({
      path,
      grant,
      grantedUsers: grant === PageGrant.GRANT_OWNER ? [creator._id] : [],
      creator: creator._id,
      lastUpdateUser: creator._id,
      isEmpty: true,
    });
    const pageId = String(page._id);
    const revision = await prisma.revisions.create({
      data: {
        pageId,
        body: 'quoted text',
        format: 'markdown',
        authorId: String(creator._id),
      },
    });
    const comment = await prisma.comments.create({
      data: {
        pageId,
        creatorId: String(creator._id),
        comment: inlineComment,
        isInline: true,
        quote: 'quoted',
        prefix: '',
        suffix: '',
        approxOffset: 0,
        anchorOriginRevisionId: revision.id,
      },
    });
    return { pageId, revisionId: revision.id, inlineCommentId: comment.id };
  };

  // Error messages may name the requested id; mask the target's ids so two
  // answers can be compared as a whole.
  const masked = (res: request.Response, target: Target) => ({
    status: res.status,
    body: JSON.parse(
      JSON.stringify(res.body)
        .replaceAll(target.pageId, '<id>')
        .replaceAll(target.revisionId, '<id>')
        .replaceAll(target.inlineCommentId, '<id>'),
    ),
  });

  const READS_AND_WRITES: ReadonlyArray<
    readonly [string, (target: Target) => request.Test]
  > = [
    [
      'reading its inline comments (GET /comments)',
      (target) =>
        request(app).get('/_api/v3/comments').query({ pageId: target.pageId }),
    ],
    [
      'adding an inline comment (POST /inline-comments)',
      (target) =>
        request(app)
          .post('/_api/v3/inline-comments')
          .send({
            pageId: target.pageId,
            anchorOriginRevisionId: target.revisionId,
            comment: 'a new inline comment',
            anchor: {
              quote: 'quoted',
              prefix: '',
              suffix: ' text',
              approxOffset: 0,
            },
          }),
    ],
    [
      'reacting to its inline comment (PUT /comments/:id/reactions)',
      (target) =>
        request(app)
          .put(`/_api/v3/comments/${target.inlineCommentId}/reactions`)
          .send({ emoji: 'unicode:+1', isReacted: true }),
    ],
  ];

  const setUserPagesDisabled = (value: boolean) =>
    configManager.updateConfigs({ 'security:disableUserPages': value });

  beforeAll(async () => {
    crowi = await getInstance();
    crowi.setupCommentService();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    const User = mongoose.model<IUserHasId>('User');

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

    userPage = await seedPage(
      USER_PAGE_PATH,
      PageGrant.GRANT_PUBLIC,
      owner,
      USER_PAGE_INLINE_COMMENT,
    );
    forbiddenPage = await seedPage(
      FORBIDDEN_PATH,
      PageGrant.GRANT_OWNER,
      other,
      'FORBIDDEN-PAGE-INLINE-COMMENT',
    );

    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);

    app = express();
    app.use(express.json());
    app.use((req: Request & { user?: IUserHasId }, res, next) => {
      Object.assign(res, responseHelpers.response);
      req.user = owner;
      next();
    });
    app.use(
      '/_api/v3/inline-comments',
      createInlineCommentRouteHandlersFactory(crowi),
    );
    const commentsRouter = express.Router();
    commentsRouter.put(
      '/:id/reactions',
      updateCommentReactionRouteHandlersFactory(crowi),
    );
    app.use('/_api/v3/comments', commentsRouter);
    app.use('/_api/v3/comments', listCommentsRouteHandlersFactory(crowi));
  });

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    const pageIds = [userPage.pageId, forbiddenPage.pageId];
    await prisma.commentreactions.deleteMany({
      where: { pageId: { in: pageIds } },
    });
    await prisma.comments.deleteMany({ where: { pageId: { in: pageIds } } });
    await prisma.revisions.deleteMany({ where: { pageId: { in: pageIds } } });
    await Page.deleteMany({ _id: { $in: pageIds } });
    await mongoose
      .model('User')
      .deleteMany({ _id: { $in: [owner._id, other._id] } });
  });

  describe.each(READS_AND_WRITES)('%s', (_label, send) => {
    it('answers the owner of the user page as it answers a page they cannot view while the setting is on', async () => {
      await setUserPagesDisabled(true);

      const userPageAnswer = masked(await send(userPage), userPage);
      const forbiddenAnswer = masked(await send(forbiddenPage), forbiddenPage);

      expect(forbiddenAnswer.status).toBe(404);
      expect(userPageAnswer).toEqual(forbiddenAnswer);
      expect(JSON.stringify(userPageAnswer)).not.toContain(
        USER_PAGE_INLINE_COMMENT,
      );
    });

    it('is accepted for the user page again once the setting is turned back off', async () => {
      await setUserPagesDisabled(true);
      await setUserPagesDisabled(false);

      const res = await send(userPage);

      expect(res.status).toBeLessThan(300);
    });
  });

  it('returns the inline comment of the user page in the comment list once the setting is turned back off', async () => {
    await setUserPagesDisabled(true);
    await setUserPagesDisabled(false);

    const res = await request(app)
      .get('/_api/v3/comments')
      .query({ pageId: userPage.pageId });

    expect(res.body.comments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          comment: USER_PAGE_INLINE_COMMENT,
          isInline: true,
        }),
      ]),
    );
  });
});
