import { getIdStringForRef } from '@growi/core';
import { objectIdUtils } from '@growi/core/dist/utils';
import { body, query, validationResult } from 'express-validator';
import mongoose from 'mongoose';

import { CommentEvent, commentEvent } from '~/features/comment/server';
import { toLegacyCommentListItem } from '~/features/comment/server/serializers/to-comment-list-item';
import {
  SupportedAction,
  SupportedEventModel,
  SupportedTargetModel,
} from '~/interfaces/activity';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import { GlobalNotificationSettingEvent } from '../models/GlobalNotificationSetting';
import ApiResponse from '../util/apiResponse';
import { isRevisionOfPage } from '../util/is-revision-of-page';

/**
 * @swagger
 *  tags:
 *    name: Comments
 */

/**
 * @swagger
 *
 *  components:
 *    schemas:
 *      CommentBody:
 *        description: The type for Comment.comment
 *        type: string
 *        example: good
 *      CommentPosition:
 *        description: comment position
 *        type: number
 *        example: 0
 *      Comment:
 *        description: Comment
 *        type: object
 *        properties:
 *          _id:
 *            $ref: '#/components/schemas/ObjectId'
 *          __v:
 *            type: number
 *            description: DB record version
 *            example: 0
 *          page:
 *            $ref: '#/components/schemas/ObjectId'
 *          creator:
 *            $ref: '#/components/schemas/ObjectId'
 *          revision:
 *            $ref: '#/components/schemas/ObjectId'
 *          comment:
 *            $ref: '#/components/schemas/CommentBody'
 *          commentPosition:
 *            $ref: '#/components/schemas/CommentPosition'
 *          createdAt:
 *            type: string
 *            description: date created at
 *            example: 2010-01-01T00:00:00.000Z
 */

/** @param {import('~/server/crowi').default} crowi Crowi instance */
export const setup = (crowi, _app) => {
  // A revision id from a request says nothing about which page it belongs to.
  const isRevisionOfPageId = async (revisionId, pageId) =>
    isRevisionOfPage(
      await prisma.revisions.findUnique({
        where: { id: revisionId },
        select: { pageId: true },
      }),
      pageId,
    );

  // Replies are one level deep and stay in the thread kind of their parent, as
  // the comment UI renders them; inline comment replies have their own route.
  const isRepliableCommentOfPageId = async (commentId, pageId) => {
    if (!objectIdUtils.isValidObjectId(commentId)) {
      return false;
    }
    const target = await prisma.comments.findUnique({
      where: { id: commentId },
      select: { pageId: true, isInline: true, replyToId: true },
    });
    return (
      target != null &&
      target.pageId === pageId &&
      target.isInline !== true &&
      target.replyToId == null
    );
  };

  const logger = loggerFactory('growi:routes:comment');
  const { Page } = crowi.models;

  const activityEvent = crowi.events.activity;

  const globalNotificationService = crowi.globalNotificationService;
  const userNotificationService = crowi.userNotificationService;

  const ObjectId = mongoose.Types.ObjectId;

  const actions = {};
  const api = {};

  actions.api = api;
  api.validators = {};

  /**
   * @swagger
   *
   *    /comments.get:
   *      get:
   *        tags: [Comments]
   *        operationId: getComments
   *        summary: /comments.get
   *        deprecated: true
   *        description: |
   *          Deprecated. Use GET /comments (apiv3) instead, which also returns inline comments.
   *          Get comments of the page of the revision
   *        parameters:
   *          - in: query
   *            name: page_id
   *            schema:
   *              $ref: '#/components/schemas/ObjectId'
   *          - in: query
   *            name: revision_id
   *            schema:
   *              $ref: '#/components/schemas/ObjectId'
   *        responses:
   *          200:
   *            description: Succeeded to get comments of the page of the revision.
   *            content:
   *              application/json:
   *                schema:
   *                  allOf:
   *                    - $ref: '#/components/schemas/ApiResponseSuccess'
   *                    - type: object
   *                      properties:
   *                        comments:
   *                          type: array
   *                          items:
   *                            $ref: '#/components/schemas/Comment'
   *                          description: List of comments for the page revision
   *          403:
   *            $ref: '#/components/responses/Forbidden'
   *          500:
   *            $ref: '#/components/responses/InternalServerError'
   */
  /**
   * @api {get} /comments.get Get comments of the page of the revision
   * @apiName GetComments
   * @apiGroup Comment
   *
   * @apiParam {String} page_id Page Id.
   * @apiParam {String} revision_id Revision Id.
   */
  api.get = async (req, res) => {
    // Query ids are validated (MongoId) by `validators.get()` + apiV1FormValidator
    // in the route chain, so malformed input is already rejected before here.
    const pageId = req.query.page_id;
    const revisionId = req.query.revision_id;
    const { isSharedPage } = req;

    // In a valid share-link context, certify-shared-page has already verified
    // that this exact page_id is the share link's related page, so bypass the
    // viewer access check — but the bypass applies ONLY to that verified
    // page_id (see the revision_id handling below).
    const isAccessible =
      isSharedPage === true ||
      (await Page.isAccessiblePageByViewer(pageId, req.user));
    if (!isAccessible) {
      return res.json(
        ApiResponse.error('Current user is not accessible to this page.'),
      );
    }

    let comments;

    try {
      // revision_id can point to a revision belonging to a different page.
      // In a share context the access bypass is scoped to the verified
      // page_id, so we must NOT honor revision_id there; fetch strictly by
      // page_id. Non-shared access honors revision_id only when it belongs to page_id.
      if (
        revisionId &&
        !isSharedPage &&
        (await isRevisionOfPageId(revisionId, pageId))
      ) {
        comments = await prisma.comments.findCommentsByRevisionId(revisionId, {
          include: { creator: true },
        });
      } else {
        comments = await prisma.comments.findCommentsByPageId(pageId, {
          include: { creator: true },
        });
      }
    } catch (err) {
      return res.json(ApiResponse.error(err));
    }

    res.json(
      ApiResponse.success({
        comments: comments.map(toLegacyCommentListItem),
      }),
    );
  };

  api.validators.get = () => {
    // Validate ids as scalar MongoId strings to close the NoSQL injection
    // surface. `.isMongoId()` alone does NOT reject array/object values:
    // `?page_id[$gt]=` (object) and, more importantly, `?page_id[0]=A&page_id[1]=B`
    // (array) both slip through, and Mongoose casts an array id into an implicit
    // `$in`. That would let one request fetch comments across multiple page_ids
    // (an IDOR that defeats the "verify id === fetch id" single-id invariant).
    // `.isString().bail()` rejects non-string values first, then `.isMongoId()`
    // validates the string. Enforcement happens at the route-level
    // `apiV1FormValidator`, which short-circuits before this handler runs.
    // page_id is required; shareLinkId / revision_id are optional.
    return [
      query('page_id')
        .isString()
        .bail()
        .isMongoId()
        .withMessage('page_id must be a valid MongoId'),
      // `checkFalsy` skips empty-string params (e.g. `revision_id=`) so external
      // API callers keep backward compatibility; matches design.md and the
      // existing `get-page-info.ts` validator.
      query('shareLinkId')
        .optional({ checkFalsy: true })
        .isString()
        .bail()
        .isMongoId()
        .withMessage('shareLinkId must be a valid MongoId'),
      query('revision_id')
        .optional({ checkFalsy: true })
        .isString()
        .bail()
        .isMongoId()
        .withMessage('revision_id must be a valid MongoId'),
    ];
  };

  api.validators.add = () => {
    const validator = [
      body('commentForm.page_id').exists(),
      body('commentForm.revision_id').exists(),
      body('commentForm.comment').exists(),
      body('commentForm.comment_position').isInt(),
      body('commentForm.is_markdown').isBoolean(),
      body('commentForm.replyTo')
        .exists()
        .custom((value) => {
          if (value === '') {
            return undefined;
          }
          return ObjectId(value);
        }),

      body('slackNotificationForm.isSlackEnabled').isBoolean().exists(),
      // Gen 2's save-time destinations (Requirement 2.2). Separate field --
      // Gen 1's isSlackEnabled/slackChannels above are left completely intact.
      body('slackNotificationForm.chatIntegrationDestinations')
        .optional()
        .isArray(),
    ];
    return validator;
  };

  /**
   * @swagger
   *
   *    /comments.add:
   *      post:
   *        tags: [Comments]
   *        operationId: addComment
   *        summary: /comments.add
   *        description: Post comment for the page
   *        requestBody:
   *          content:
   *            application/json:
   *              schema:
   *                properties:
   *                  commentForm:
   *                    type: object
   *                    required:
   *                      - page_id
   *                      - revision_id
   *                      - comment
   *                    properties:
   *                      page_id:
   *                        $ref: '#/components/schemas/ObjectId'
   *                      revision_id:
   *                        allOf:
   *                          - $ref: '#/components/schemas/ObjectId'
   *                        description: ID of a revision of the page, usually the latest one.
   *                      comment:
   *                        $ref: '#/components/schemas/CommentBody'
   *                      comment_position:
   *                        $ref: '#/components/schemas/CommentPosition'
   *                      replyTo:
   *                        allOf:
   *                          - $ref: '#/components/schemas/ObjectId'
   *                        description: >
   *                          ID of the comment to reply to. It must be a top-level
   *                          (not itself a reply), non-inline comment of the same page;
   *                          otherwise the request fails. Omit it, or send an empty
   *                          string, to post a top-level comment. To reply to an inline
   *                          comment, use POST /_api/v3/inline-comments/{id}/replies.
   *                  slackNotificationForm:
   *                    type: object
   *                    description: >
   *                      Optional. Notifies Slack channels of the new comment when Slack
   *                      integration is configured. Omit it to send no Slack notification.
   *                    properties:
   *                      isSlackEnabled:
   *                        type: boolean
   *                        description: true to send the notification.
   *                      slackChannels:
   *                        type: string
   *                        description: Comma-separated channel names, e.g. "general,dev".
   *                required:
   *                  - commentForm
   *        responses:
   *          200:
   *            description: Succeeded to post comment for the page.
   *            content:
   *              application/json:
   *                schema:
   *                  allOf:
   *                    - $ref: '#/components/schemas/ApiResponseSuccess'
   *                    - type: object
   *                      properties:
   *                        comment:
   *                          $ref: '#/components/schemas/Comment'
   *                          description: The newly created comment
   *          403:
   *            $ref: '#/components/responses/Forbidden'
   *          500:
   *            $ref: '#/components/responses/InternalServerError'
   */
  /**
   * @api {post} /comments.add Post comment for the page
   * @apiName PostComment
   * @apiGroup Comment
   *
   * @apiParam {String} page_id Page Id.
   * @apiParam {String} revision_id Revision Id.
   * @apiParam {String} comment Comment body
   * @apiParam {Number} comment_position=-1 Line number of the comment
   */
  api.add = async (req, res) => {
    const { commentForm, slackNotificationForm } = req.body;

    const errors = validationResult(req.body);
    if (!errors.isEmpty()) {
      return res.json(ApiResponse.error('コメントを入力してください。'));
    }

    const pageId = commentForm.page_id;
    const revisionId = commentForm.revision_id;
    const comment = commentForm.comment;
    const position = commentForm.comment_position || -1;
    const replyTo =
      commentForm.replyTo === '' ? undefined : commentForm.replyTo;

    // check whether accessible
    const isAccessible = await Page.isAccessiblePageByViewer(pageId, req.user);
    if (!isAccessible) {
      return res.json(
        ApiResponse.error('Current user is not accessible to this page.'),
      );
    }

    if (comment === '') {
      return res.json(ApiResponse.error('Comment text is required'));
    }

    let createdComment;
    try {
      if (!(await isRevisionOfPageId(revisionId, pageId))) {
        return res.json(
          ApiResponse.error('The revision does not belong to this page.'),
        );
      }
      if (
        replyTo != null &&
        !(await isRepliableCommentOfPageId(replyTo, pageId))
      ) {
        return res.json(
          ApiResponse.error(
            'The reply target must be a top-level, non-inline comment of this page.',
          ),
        );
      }
      createdComment = await prisma.comments.add(
        pageId,
        req.user._id,
        revisionId,
        comment,
        position,
        replyTo,
      );
      commentEvent.emit(CommentEvent.CREATE, createdComment);
    } catch (err) {
      logger.error(err);
      return res.json(ApiResponse.error(err));
    }
    // update page
    const page = await Page.findOneAndUpdate(
      { _id: { $eq: pageId } },
      {
        lastUpdateUser: req.user,
        updatedAt: new Date(),
      },
    );

    const parameters = {
      targetModel: SupportedTargetModel.MODEL_PAGE,
      target: page,
      eventModel: SupportedEventModel.MODEL_COMMENT,
      event: createdComment.id,
      action: SupportedAction.ACTION_COMMENT_CREATE,
      contributor: req.user,
    };

    const { generatePreNotify, notify: notifyMentions } =
      await crowi.commentService.prepareMentionNotifications(
        createdComment._id,
        req.user._id,
        res.locals.activity._id,
        page,
      );

    activityEvent.emit(
      'update',
      res.locals.activity._id,
      parameters,
      page,
      generatePreNotify,
    );

    res.json(
      ApiResponse.success({
        comment: {
          ...createdComment,
          page: createdComment.pageId,
          creator: createdComment.creatorId,
          revision: createdComment.revisionId,
          replyTo: createdComment.replyToId,
        },
      }),
    );

    try {
      await notifyMentions();
    } catch (err) {
      logger.error('Mention notification failed', err);
    }

    // global notification
    try {
      await globalNotificationService.fire(
        GlobalNotificationSettingEvent.COMMENT,
        page,
        req.user,
        {
          comment: createdComment,
        },
      );
    } catch (err) {
      logger.error('Comment notification　failed', err);
    }

    // slack notification
    const { isSlackEnabled = false, slackChannels } =
      slackNotificationForm ?? {};
    const gen2Destinations =
      slackNotificationForm?.chatIntegrationDestinations ?? [];
    // Gen 2 must be reachable even when Gen 1's isSlackEnabled is off
    // (Requirement 12.1, 12.2, 12.3).
    if (isSlackEnabled || gen2Destinations.length > 0) {
      try {
        const results = await userNotificationService.fire(
          page,
          req.user,
          slackChannels,
          'comment',
          {},
          createdComment,
          gen2Destinations,
          isSlackEnabled,
        );
        results.forEach((result) => {
          if (result.status === 'rejected') {
            logger.error('Create user notification failed', result.reason);
          }
        });
      } catch (err) {
        logger.error('Create user notification failed', err);
      }
    }
  };

  /**
   * @swagger
   *
   *    /comments.update:
   *      post:
   *        tags: [Comments]
   *        operationId: updateComment
   *        summary: /comments.update
   *        description: Update comment dody
   *        requestBody:
   *          content:
   *            application/json:
   *              schema:
   *                properties:
   *                  commentForm:
   *                    type: object
   *                    required:
   *                      - comment_id
   *                      - revision_id
   *                      - comment
   *                    properties:
   *                      comment_id:
   *                        $ref: '#/components/schemas/ObjectId'
   *                      revision_id:
   *                        allOf:
   *                          - $ref: '#/components/schemas/ObjectId'
   *                        description: >
   *                          ID of a revision of the comment's page, usually the latest one.
   *                          The comment is re-linked to this revision.
   *                      comment:
   *                        $ref: '#/components/schemas/CommentBody'
   *                required:
   *                  - commentForm
   *        responses:
   *          200:
   *            description: Succeeded to update comment dody.
   *            content:
   *              application/json:
   *                schema:
   *                  allOf:
   *                    - $ref: '#/components/schemas/ApiResponseSuccess'
   *                    - type: object
   *                      properties:
   *                        comment:
   *                          $ref: '#/components/schemas/Comment'
   *                          description: The updated comment
   *          403:
   *            $ref: '#/components/responses/Forbidden'
   *          500:
   *            $ref: '#/components/responses/InternalServerError'
   */
  /**
   * @api {post} /comments.update Update comment dody
   * @apiName UpdateComment
   * @apiGroup Comment
   */
  api.update = async (req, res) => {
    const { commentForm } = req.body;

    const commentStr = commentForm?.comment;
    const commentId = commentForm?.comment_id;
    const revisionId = commentForm?.revision_id;

    if (commentStr === '') {
      return res.json(ApiResponse.error('Comment text is required'));
    }

    if (commentId == null) {
      return res.json(ApiResponse.error("'comment_id' is undefined"));
    }

    let updatedComment;
    try {
      const comment = await prisma.comments.findUnique({
        select: {
          pageId: true,
          creatorId: true,
        },
        where: {
          id: commentId,
        },
      });

      if (comment == null) {
        throw new Error('This comment does not exist.');
      }

      // check whether accessible
      const pageId = comment.pageId;
      const isAccessible = await Page.isAccessiblePageByViewer(
        pageId,
        req.user,
      );
      if (!isAccessible) {
        throw new Error('Current user is not accessible to this page.');
      }
      if (req.user._id.toString() !== comment.creatorId.toString()) {
        throw new Error('Current user is not operatable to this comment.');
      }

      if (!(await isRevisionOfPageId(revisionId, pageId))) {
        throw new Error('The revision does not belong to this page.');
      }

      updatedComment = await prisma.comments.update({
        where: {
          id: commentId,
        },
        data: {
          comment: commentStr,
          revision: {
            connect: {
              id: revisionId,
            },
          },
        },
      });
      commentEvent.emit(CommentEvent.UPDATE, updatedComment);
    } catch (err) {
      logger.error(err);
      return res.json(ApiResponse.error(err));
    }

    const parameters = { action: SupportedAction.ACTION_COMMENT_UPDATE };
    activityEvent.emit('update', res.locals.activity._id, parameters);

    res.json(
      ApiResponse.success({
        comment: {
          ...updatedComment,
          page: updatedComment.pageId,
          creator: updatedComment.creatorId,
          revision: updatedComment.revisionId,
          replyTo: updatedComment.replyToId,
        },
      }),
    );

    // process notification if needed
  };

  /**
   * @swagger
   *
   *    /comments.remove:
   *      post:
   *        tags: [Comments]
   *        operationId: removeComment
   *        summary: /comments.remove
   *        description: Remove specified comment
   *        requestBody:
   *          content:
   *            application/json:
   *              schema:
   *                properties:
   *                  comment_id:
   *                    $ref: '#/components/schemas/ObjectId'
   *                required:
   *                  - comment_id
   *        responses:
   *          200:
   *            description: Succeeded to remove specified comment.
   *            content:
   *              application/json:
   *                schema:
   *                  $ref: '#/components/schemas/ApiResponseSuccess'
   *          403:
   *            $ref: '#/components/responses/Forbidden'
   *          500:
   *            $ref: '#/components/responses/InternalServerError'
   */
  /**
   * @api {post} /comments.remove Remove specified comment
   * @apiName RemoveComment
   * @apiGroup Comment
   *
   * @apiParam {String} comment_id Comment Id.
   */
  api.remove = async (req, res) => {
    const commentId = req.body.comment_id;
    if (!commentId) {
      return Promise.resolve(
        res.json(ApiResponse.error("'comment_id' is undefined")),
      );
    }

    try {
      const comment = await prisma.comments.findUnique({
        include: {
          page: true,
        },
        where: {
          id: commentId,
        },
      });

      if (comment == null) {
        throw new Error('This comment does not exist.');
      }

      // check whether accessible
      const pageId = comment.pageId;
      const isAccessible = await Page.isAccessiblePageByViewer(
        pageId,
        req.user,
      );
      if (!isAccessible) {
        throw new Error('Current user is not accessible to this page.');
      }
      if (getIdStringForRef(req.user) !== comment.creatorId) {
        throw new Error('Current user is not operatable to this comment.');
      }

      await prisma.comments.removeWithReplies(comment.id);
      // The comment is already deleted; a failed count refresh must not turn that into an error response.
      try {
        await Page.updateCommentCount(comment.pageId);
      } catch (err) {
        logger.error('Failed to update the comment count', err);
      }
      commentEvent.emit(CommentEvent.DELETE, comment);
    } catch (err) {
      return res.json(ApiResponse.error(err));
    }

    const parameters = { action: SupportedAction.ACTION_COMMENT_REMOVE };
    activityEvent.emit('update', res.locals.activity._id, parameters);

    return res.json(ApiResponse.success({}));
  };

  return actions;
};
