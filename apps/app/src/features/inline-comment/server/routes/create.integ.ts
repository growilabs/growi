/**
 * Integration tests for POST /_api/v3/inline-comments (task 3.5).
 *
 * `accessTokenParser`/`loginRequired` are mocked to a passthrough that injects
 * `req.user` (the codebase's established pattern — see
 * `apps/app/src/server/routes/apiv3/page/export.integ.ts`); everything else
 * (express-validator chain, `apiV3FormValidator`, `findPageAndMetaDataByViewer`,
 * `InlineCommentService`, and the real `comments`/`pages` collections) runs for
 * real against the app-integration MongoDB.
 *
 * Requirements: 1.1-1.7, 1.5, 1.6, 6.1
 */

import { type IUserHasId, PageGrant } from '@growi/core';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose, { type HydratedDocument, Types } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import { SupportedAction, SupportedTargetModel } from '~/interfaces/activity';
import type Crowi from '~/server/crowi';
import type { PageDocument } from '~/server/models/page';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { prisma } from '~/utils/prisma';

import { createInlineCommentRouteHandlersFactory } from './create';

type AuthenticatedRequest = Request & {
  user?: HydratedDocument<IUserHasId>;
};

const passthroughMiddleware = (
  _req: Request,
  _res: Response,
  next: NextFunction,
) => next();

vi.mock('~/server/middlewares/access-token-parser', () => ({
  accessTokenParser: () => passthroughMiddleware,
}));

vi.mock('~/server/middlewares/login-required', () => ({
  default: () => passthroughMiddleware,
}));

const FIXTURE_ROOT = '/inline-comment-create-route-integ';
const requesterUsername = 'inline-comment-create-route-integ-requester';
const ownerUsername = 'inline-comment-create-route-integ-owner';
const mentionedUsername = 'inline-comment-create-route-integ-mentioned';
const readOnlyUsername = 'inline-comment-create-route-integ-readonly';

describe('POST /_api/v3/inline-comments', () => {
  let app: express.Application;
  let crowi: Crowi;
  let requester: HydratedDocument<IUserHasId>;
  let owner: HydratedDocument<IUserHasId>;
  let mentionedUser: HydratedDocument<IUserHasId>;
  let readOnlyUser: HydratedDocument<IUserHasId>;
  let publicPage: HydratedDocument<PageDocument>;
  let forbiddenPage: HydratedDocument<PageDocument>;

  const mountAppAs = (requesterUser: HydratedDocument<IUserHasId>) => {
    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);

    const mounted = express();
    mounted.use(express.json());
    mounted.use((_req, res, next) => {
      Object.assign(res, responseHelpers.response);
      next();
    });
    mounted.use((req: AuthenticatedRequest, _res, next) => {
      req.user = requesterUser;
      next();
    });
    mounted.use(
      '/_api/v3/inline-comments',
      createInlineCommentRouteHandlersFactory(crowi),
    );
    return mounted;
  };

  beforeAll(async () => {
    crowi = await getInstance();
    crowi.setupCommentService();
    const { Page } = crowi.models;
    const User = mongoose.model<IUserHasId>('User');

    await User.deleteMany({
      username: {
        $in: [
          requesterUsername,
          ownerUsername,
          mentionedUsername,
          readOnlyUsername,
        ],
      },
    });
    requester = await User.create({
      name: requesterUsername,
      username: requesterUsername,
      email: `${requesterUsername}@example.com`,
    });
    owner = await User.create({
      name: ownerUsername,
      username: ownerUsername,
      email: `${ownerUsername}@example.com`,
    });
    mentionedUser = await User.create({
      name: mentionedUsername,
      username: mentionedUsername,
      email: `${mentionedUsername}@example.com`,
    });
    // Read-only-user restriction (requirements.md Requirement 1, AC 1.1/1.4):
    // `security:isRomUserAllowedToComment` defaults to false
    // (config-definition.ts), so this user is denied by
    // `excludeReadOnlyUserIfCommentNotAllowed` with no further config setup.
    readOnlyUser = await User.create({
      name: readOnlyUsername,
      username: readOnlyUsername,
      email: `${readOnlyUsername}@example.com`,
      readOnly: true,
    });

    publicPage = await Page.create({
      path: `${FIXTURE_ROOT}/public`,
      grant: PageGrant.GRANT_PUBLIC,
      creator: owner._id,
      lastUpdateUser: owner._id,
      // constructBasicPageInfo() dereferences page.revision! for non-empty
      // pages; this fixture only needs to pass the viewer-filtered
      // existence/permission check, so isEmpty:true takes the
      // no-revision-required branch.
      isEmpty: true,
    });
    forbiddenPage = await Page.create({
      path: `${FIXTURE_ROOT}/forbidden`,
      grant: PageGrant.GRANT_OWNER,
      grantedUsers: [owner._id],
      creator: owner._id,
      lastUpdateUser: owner._id,
    });

    app = mountAppAs(requester);
  }, 120_000);

  afterAll(async () => {
    const { Page } = crowi.models;
    await Page.deleteMany({
      _id: { $in: [publicPage._id, forbiddenPage._id] },
    });
    await crowi.models.User.deleteMany({
      username: {
        $in: [
          requesterUsername,
          ownerUsername,
          mentionedUsername,
          readOnlyUsername,
        ],
      },
    });
    await prisma.inappnotifications.deleteMany({
      where: { userId: mentionedUser._id.toString() },
    });
  });

  const validBody = () => ({
    pageId: String(publicPage._id),
    anchorOriginRevisionId: String(new Types.ObjectId()),
    comment: 'inline comment body',
    anchor: {
      quote: 'quoted text',
      prefix: 'before ',
      suffix: ' after',
      approxOffset: 10,
    },
  });

  it('creates an origin inline comment (201) and persists the anchor verbatim', async () => {
    const res = await request(app)
      .post('/_api/v3/inline-comments')
      .send(validBody());

    expect(res.status).toBe(201);
    expect(res.body.inlineComment).toMatchObject({
      pageId: String(publicPage._id),
      comment: 'inline comment body',
      anchor: {
        quote: 'quoted text',
        prefix: 'before ',
        suffix: ' after',
        approxOffset: 10,
      },
    });

    const row = await prisma.comments.findUnique({
      where: { id: res.body.inlineComment.id },
    });
    expect(row?.isInline).toBe(true);
  });

  it('updates the stored page commentCount to the total after creating (requirement 7.4)', async () => {
    // A stale stored value, so only the post-write refresh can make it match.
    await crowi.models.Page.updateOne(
      { _id: publicPage._id },
      { commentCount: 999 },
    );

    const res = await request(app)
      .post('/_api/v3/inline-comments')
      .send(validBody());

    expect(res.status).toBe(201);

    const total = await prisma.comments.count({
      where: { pageId: String(publicPage._id) },
    });
    const stored = await crowi.models.Page.findById(publicPage._id).select(
      'commentCount',
    );
    expect(stored?.commentCount).toBe(total);
  });

  it('notifies a user mentioned by @username in the comment body (requirement 3.2)', async () => {
    const res = await request(app)
      .post('/_api/v3/inline-comments')
      .send({
        ...validBody(),
        comment: `hello @${mentionedUsername}, please take a look`,
      });

    expect(res.status).toBe(201);

    // Observable side effect of CommentService.prepareMentionNotifications ->
    // InAppNotificationService.insertMentionNotifications: a real
    // InAppNotification row for the mentioned user, targeting the page the
    // comment was posted on. This mirrors the row shape
    // insertMentionNotifications() writes (see
    // src/server/service/in-app-notification.ts).
    const notification = await prisma.inappnotifications.findFirst({
      where: {
        userId: mentionedUser._id.toString(),
        action: SupportedAction.ACTION_COMMENT_MENTION,
        target: publicPage._id.toString(),
        targetModel: SupportedTargetModel.MODEL_PAGE,
      },
    });
    expect(notification).not.toBeNull();
  });

  it('returns 400 when a read-only user (not allowed to comment) attempts to create', async () => {
    const readOnlyApp = mountAppAs(readOnlyUser);
    const res = await request(readOnlyApp)
      .post('/_api/v3/inline-comments')
      .send(validBody());

    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([
      expect.objectContaining({ code: 'validation_failed' }),
    ]);
  });

  it('creates the comment (201) for a read-only user when the config allows it (requirement 3.3)', async () => {
    // `excludeReadOnlyUserIfCommentNotAllowed` reads this config at request
    // time — flip it on for this one request, then restore the default
    // (false) so the earlier "denied" test above is not affected by order.
    await crowi.configManager.updateConfig(
      'security:isRomUserAllowedToComment',
      true,
    );
    try {
      const readOnlyApp = mountAppAs(readOnlyUser);
      const res = await request(readOnlyApp)
        .post('/_api/v3/inline-comments')
        .send(validBody());

      // Same status/body shape as the normal-user success test above — this
      // is what "unchanged success response" (requirement 3.3) means here.
      expect(res.status).toBe(201);
      expect(res.body.inlineComment).toMatchObject({
        pageId: String(publicPage._id),
        comment: 'inline comment body',
        anchor: {
          quote: 'quoted text',
          prefix: 'before ',
          suffix: ' after',
          approxOffset: 10,
        },
      });
    } finally {
      await crowi.configManager.updateConfig(
        'security:isRomUserAllowedToComment',
        false,
      );
    }
  });

  it('returns 400 and stores nothing when anchorOriginRevisionId is a revision of another page', async () => {
    const otherPageId = new Types.ObjectId().toString();
    const otherRevision = await prisma.revisions.create({
      data: {
        id: String(new Types.ObjectId()),
        pageId: otherPageId,
        body: 'other page body',
        format: 'markdown',
        authorId: String(owner._id),
      },
    });
    const before = await prisma.comments.count({
      where: { anchorOriginRevisionId: otherRevision.id },
    });

    const res = await request(app)
      .post('/_api/v3/inline-comments')
      .send({ ...validBody(), anchorOriginRevisionId: otherRevision.id });

    expect(res.status).toBe(400);
    expect(
      await prisma.comments.count({
        where: { anchorOriginRevisionId: otherRevision.id },
      }),
    ).toBe(before);

    await prisma.revisions.deleteMany({ where: { id: otherRevision.id } });
  });

  it('returns 400 when anchor.quote is empty (service precondition)', async () => {
    const res = await request(app)
      .post('/_api/v3/inline-comments')
      .send({ ...validBody(), anchor: { ...validBody().anchor, quote: '' } });

    expect(res.status).toBe(400);
  });

  it('returns 400 when pageId is not a valid MongoId (express-validator)', async () => {
    const res = await request(app)
      .post('/_api/v3/inline-comments')
      .send({ ...validBody(), pageId: 'not-an-id' });

    expect(res.status).toBe(400);
  });

  it('returns 404 for a nonexistent pageId', async () => {
    const res = await request(app)
      .post('/_api/v3/inline-comments')
      .send({ ...validBody(), pageId: String(new Types.ObjectId()) });

    expect(res.status).toBe(404);
    expect(res.body.errors).toEqual([
      expect.objectContaining({ code: 'notfound_or_forbidden' }),
    ]);
  });

  it('returns 404 (uniform, not 403) when the requester lacks view permission on the page', async () => {
    // See apps/app/.claude/rules/page-write-action-403-404.md — an
    // authenticated-but-unauthorized caller must not be able to distinguish
    // "does not exist" from "exists but I cannot see it".
    const res = await request(app)
      .post('/_api/v3/inline-comments')
      .send({ ...validBody(), pageId: String(forbiddenPage._id) });

    expect(res.status).toBe(404);
    expect(res.body.errors).toEqual([
      expect.objectContaining({ code: 'notfound_or_forbidden' }),
    ]);
  });

  describe('with a part of the page markdown instead of an anchor (requirement 26)', () => {
    const BODY = [
      'Intro with **bold** words.',
      '',
      'repeat here',
      '',
      'and repeat there',
      '',
      '![only an image](https://example.com/a.png)',
    ].join('\n');

    let markdownPage: HydratedDocument<PageDocument>;
    let olderRevisionId: string;
    let latestRevisionId: string;

    const createRevision = async (pageId: string, body: string) =>
      prisma.revisions.create({
        data: {
          id: String(new Types.ObjectId()),
          pageId,
          body,
          format: 'markdown',
          authorId: String(owner._id),
        },
      });

    beforeAll(async () => {
      const { Page } = crowi.models;
      markdownPage = await Page.create({
        path: `${FIXTURE_ROOT}/markdown`,
        grant: PageGrant.GRANT_PUBLIC,
        creator: owner._id,
        lastUpdateUser: owner._id,
      });
      const pageId = String(markdownPage._id);
      olderRevisionId = (await createRevision(pageId, 'an older body')).id;
      latestRevisionId = (await createRevision(pageId, BODY)).id;
      await Page.updateOne(
        { _id: markdownPage._id },
        { revision: latestRevisionId },
      );
    });

    afterAll(async () => {
      const pageId = String(markdownPage._id);
      await prisma.comments.deleteMany({ where: { pageId } });
      await prisma.revisions.deleteMany({ where: { pageId } });
      await crowi.models.Page.deleteMany({ _id: markdownPage._id });
    });

    const markdownBody = (fields: Record<string, unknown>) => ({
      pageId: String(markdownPage._id),
      comment: 'markdown mode comment',
      ...fields,
    });

    const errorOf = (res: request.Response) => res.body.errors?.[0];

    it('creates the comment (201) with an anchor computed from the rendered text, taken from the latest revision', async () => {
      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send(markdownBody({ markdownQuote: '**bold** words' }));

      expect(res.status).toBe(201);
      expect(res.body.inlineComment).toMatchObject({
        anchorOriginRevisionId: latestRevisionId,
        anchor: {
          quote: 'bold words',
          prefix: 'Intro with ',
          approxOffset: 'Intro with '.length,
        },
      });

      const row = await prisma.comments.findUnique({
        where: { id: res.body.inlineComment.id },
      });
      expect(row).toMatchObject({
        isInline: true,
        quote: 'bold words',
        anchorOriginRevisionId: latestRevisionId,
      });
    });

    it('records the same create activity as the anchor mode', async () => {
      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send(markdownBody({ markdownQuote: 'Intro' }));

      expect(res.status).toBe(201);
      const activity = await prisma.activities.findFirst({
        where: {
          event: res.body.inlineComment.id,
          action: SupportedAction.ACTION_INLINE_COMMENT_CREATE,
        },
      });
      expect(activity).not.toBeNull();
    });

    it('accepts the latest revision id', async () => {
      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send(
          markdownBody({
            markdownQuote: 'Intro',
            revisionId: latestRevisionId,
          }),
        );

      expect(res.status).toBe(201);
    });

    it('anchors the occurrence that starts at markdownOffset', async () => {
      const secondOffset = BODY.lastIndexOf('repeat');

      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send(
          markdownBody({
            markdownQuote: 'repeat',
            markdownOffset: secondOffset,
          }),
        );

      expect(res.status).toBe(201);
      expect(res.body.inlineComment.anchor).toMatchObject({
        quote: 'repeat',
        prefix: expect.stringMatching(/and $/),
        suffix: expect.stringMatching(/^ there/),
      });
    });

    it('returns 400 inline-comment-quote-not-found and stores nothing when the quote is not in the latest revision', async () => {
      const before = await prisma.comments.count({
        where: { pageId: String(markdownPage._id) },
      });

      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send(markdownBody({ markdownQuote: 'an older body' }));

      expect(res.status).toBe(400);
      expect(errorOf(res)).toMatchObject({
        code: 'inline-comment-quote-not-found',
      });
      expect(
        await prisma.comments.count({
          where: { pageId: String(markdownPage._id) },
        }),
      ).toBe(before);
    });

    it('returns 400 inline-comment-quote-ambiguous with every candidate when the quote occurs more than once', async () => {
      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send(markdownBody({ markdownQuote: 'repeat' }));

      expect(res.status).toBe(400);
      expect(errorOf(res)).toMatchObject({
        code: 'inline-comment-quote-ambiguous',
        args: {
          total: 2,
          candidates: [
            {
              offset: BODY.indexOf('repeat'),
              line: 3,
              snippet: expect.stringContaining('repeat here'),
            },
            {
              offset: BODY.lastIndexOf('repeat'),
              line: 5,
              snippet: expect.stringContaining('and repeat there'),
            },
          ],
        },
      });
    });

    it('returns 400 inline-comment-quote-offset-mismatch with the candidates when no occurrence starts at markdownOffset', async () => {
      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send(
          markdownBody({
            markdownQuote: 'repeat',
            markdownOffset: BODY.indexOf('repeat') + 1,
          }),
        );

      expect(res.status).toBe(400);
      expect(errorOf(res)).toMatchObject({
        code: 'inline-comment-quote-offset-mismatch',
        args: {
          total: 2,
          candidates: [
            expect.objectContaining({ offset: BODY.indexOf('repeat') }),
            expect.objectContaining({ offset: BODY.lastIndexOf('repeat') }),
          ],
        },
      });
    });

    it('returns 400 inline-comment-quote-not-anchorable for a range that shows no text', async () => {
      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send(
          markdownBody({
            markdownQuote: '![only an image](https://example.com/a.png)',
          }),
        );

      expect(res.status).toBe(400);
      expect(errorOf(res)).toMatchObject({
        code: 'inline-comment-quote-not-anchorable',
      });
    });

    it('returns 409 inline-comment-revision-outdated when revisionId is not the latest revision', async () => {
      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send(
          markdownBody({ markdownQuote: 'Intro', revisionId: olderRevisionId }),
        );

      expect(res.status).toBe(409);
      expect(errorOf(res)).toMatchObject({
        code: 'inline-comment-revision-outdated',
      });
    });

    it.each([
      ['markdownOffset', { markdownOffset: 0 }],
      ['revisionId', { revisionId: String(new Types.ObjectId()) }],
    ])('returns 400 when an anchor is sent with %s', async (_field, extra) => {
      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send({ ...validBody(), pageId: String(markdownPage._id), ...extra });

      expect(res.status).toBe(400);
      expect(errorOf(res)).toMatchObject({ code: 'validation_failed' });
    });

    it('returns 400 and stores nothing when both an anchor and a markdown quote are sent', async () => {
      const before = await prisma.comments.count({
        where: { pageId: String(markdownPage._id) },
      });

      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send({
          ...validBody(),
          pageId: String(markdownPage._id),
          markdownQuote: 'Intro',
        });

      expect(res.status).toBe(400);
      expect(errorOf(res)).toMatchObject({ code: 'validation_failed' });
      expect(
        await prisma.comments.count({
          where: { pageId: String(markdownPage._id) },
        }),
      ).toBe(before);
    });

    it('returns 400 for an empty markdown quote', async () => {
      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send(markdownBody({ markdownQuote: '' }));

      expect(res.status).toBe(400);
    });

    it('returns 400 for a markdown quote longer than 2000 characters', async () => {
      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send(markdownBody({ markdownQuote: 'a'.repeat(2001) }));

      expect(res.status).toBe(400);
      expect(errorOf(res)).toMatchObject({ code: 'validation_failed' });
    });

    it('returns 400 when neither an anchor nor a markdown quote is sent', async () => {
      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send(markdownBody({}));

      expect(res.status).toBe(400);
    });

    it('returns 404 (uniform) when the requester lacks view permission on the page', async () => {
      const res = await request(app)
        .post('/_api/v3/inline-comments')
        .send(
          markdownBody({
            pageId: String(forbiddenPage._id),
            markdownQuote: 'anything',
          }),
        );

      expect(res.status).toBe(404);
      expect(errorOf(res)).toMatchObject({ code: 'notfound_or_forbidden' });
    });
  });
});
