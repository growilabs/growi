import { SCOPE } from '@growi/core/dist/interfaces';
import { ErrorV3 } from '@growi/core/dist/models';
import { serializeUserSecurely } from '@growi/core/dist/models/serializers';
import express from 'express';
import { param, query } from 'express-validator';

import { accessTokenParser } from '~/server/middlewares/access-token-parser';
import loginRequiredFactory from '~/server/middlewares/login-required';
import { isDisabledUserPagePath } from '~/server/service/page/is-disabled-user-page-path';
import {
  getAppliedAtForRevisionFilter,
  normalizeLatestRevisionIfBroken,
} from '~/server/service/revision/normalize-latest-revision-if-broken';
import { isRevisionOfPage } from '~/server/util/is-revision-of-page';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import { apiV3FormValidator } from '../../middlewares/apiv3-form-validator';
import { setup as certifySharedPageSetup } from '../../middlewares/certify-shared-page';

const logger = loggerFactory('growi:routes:apiv3:pages');

const router = express.Router();

/**
 * @swagger
 * components:
 *   schemas:
 *     Revision:
 *       type: object
 *       properties:
 *         _id:
 *           type: string
 *           description: The revision ID
 *         format:
 *           type: string
 *           description: The format of the revision
 *         pageId:
 *           type: string
 *           description: The ID of the page the revision belongs to
 *         body:
 *           type: string
 *           description: The content of the revision
 *         author:
 *           $ref: '#/components/schemas/User'
 *         origin:
 *           type: string
 *           description: The origin of the revision
 *         hasDiffToPrev:
 *           type: boolean
 *           description: Whether the revision has differences to the previous one
 *         createdAt:
 *           type: string
 *           format: date-time
 *           description: The creation time of the revision
 *         __v:
 *           type: integer
 *           description: The version key of the revision
 */
/**
 * @param {import('~/server/crowi').default} crowi Crowi instance
 * @returns {import('express').Router} router
 */
export const setup = (crowi) => {
  const certifySharedPage = certifySharedPageSetup(crowi);
  const loginRequired = loginRequiredFactory(crowi, true);

  const { Page } = crowi.models;

  // A share link stands in for view permission, but not for the
  // disableUserPages setting (the page API refuses user pages either way).
  // isAccessiblePageByViewer already refuses pages under /user; the path check
  // adds /user itself and the share-link case, which it does not cover.
  const isRefusedPage = async (pageId, user, isSharedPage) => {
    if (!isSharedPage && !(await Page.isAccessiblePageByViewer(pageId, user))) {
      return true;
    }
    const page = await Page.findOne({ _id: pageId }).select('path').lean();
    return page != null && isDisabledUserPagePath(page.path);
  };

  const validator = {
    retrieveRevisions: [
      query('pageId')
        .isString()
        .bail()
        .isMongoId()
        .withMessage('pageId is required'),
      query('offset')
        .if((value) => value != null)
        .isInt({ min: 0 })
        .withMessage('offset must be int'),
      query('limit')
        .if((value) => value != null)
        .isInt({ max: 100 })
        .withMessage('You should set less than 100 or not to set limit.'),
    ],
    retrieveRevisionById: [
      query('pageId')
        .isString()
        .bail()
        .isMongoId()
        .withMessage('pageId is required'),
      param('id').isMongoId().withMessage('id is required'),
    ],
  };

  /**
   * @swagger
   *
   *    /revisions/list:
   *      get:
   *        tags: [Revisions]
   *        description: Get revisions by page id
   *        parameters:
   *          - in: query
   *            name: pageId
   *            schema:
   *              type: string
   *              description: page id
   *          - in: query
   *            name: page
   *            description: selected page number
   *            schema:
   *              type: number
   *          - in: query
   *            name: limit
   *            description: page item limit
   *            schema:
   *              type: number
   *        responses:
   *          200:
   *            description: Return revisions belong to page
   *            content:
   *              application/json:
   *               schema:
   *                properties:
   *                  revisions:
   *                    type: array
   *                    items:
   *                      $ref: '#/components/schemas/Revision'
   *                  totalCount:
   *                    type: number
   *                    description: total count of revisions
   *                  offset:
   *                    type: number
   *                    description: offset of the revisions
   */
  router.get(
    '/list',
    certifySharedPage,
    accessTokenParser([SCOPE.READ.FEATURES.PAGE], { acceptLegacy: true }),
    loginRequired,
    validator.retrieveRevisions,
    apiV3FormValidator,
    async (req, res) => {
      const pageId = req.query.pageId;
      const limit =
        req.query.limit ||
        (await crowi.configManager.getConfig(
          'customize:showPageLimitationS',
        )) ||
        10;
      const { isSharedPage } = req;
      const offset = req.query.offset || 0;

      try {
        if (await isRefusedPage(pageId, req.user, isSharedPage)) {
          return res.apiv3Err(
            new ErrorV3(
              'Current user is not accessible to this page.',
              'forbidden-page',
            ),
            403,
          );
        }

        // Normalize the latest revision which was borken by the migration script '20211227060705-revision-path-to-page-id-schema-migration--fixed-7549.js' provided by v6.1.0 - v7.0.15
        try {
          await normalizeLatestRevisionIfBroken(pageId);
        } catch (err) {
          logger.error('Error occurred in normalizing the latest revision');
        }

        const appliedAt = await getAppliedAtForRevisionFilter();

        const paginationOption = {};

        if (limit > 0) {
          // NOTE: prisma does not accept skip without take
          paginationOption.limit = limit;
          paginationOption.offset = offset;
        }

        const queryCondition = {
          pageId,
          ...(appliedAt != null && { createdAt: { gt: appliedAt } }),
        };

        // https://redmine.weseek.co.jp/issues/151652
        const paginateResult = await prisma.revisions.paginate({
          where: queryCondition,
          orderBy: { createdAt: 'desc' },
          include: { author: true },
          ...paginationOption,
        });

        paginateResult.docs.forEach((doc) => {
          if (doc.author != null) {
            doc.author = serializeUserSecurely(doc.author);
          }
        });

        const result = {
          revisions: paginateResult.docs,
          totalCount: paginateResult.totalDocs,
          offset: paginateResult.offset,
        };

        return res.apiv3(result);
      } catch (err) {
        const msg = 'Error occurred in getting revisions by page` id';
        logger.error('Error', err);
        return res.apiv3Err(new ErrorV3(msg, 'failed-to-find-revisions'), 500);
      }
    },
  );

  /**
   * @swagger
   *
   *    /revisions/{id}:
   *      get:
   *        tags: [Revisions]
   *        description: Get one revision by id
   *        parameters:
   *          - in: query
   *            name: pageId
   *            required: true
   *            description: page id
   *            schema:
   *              type: string
   *          - in: path
   *            name: id
   *            required: true
   *            description: revision id
   *            schema:
   *              type: string
   *        responses:
   *          200:
   *            description: Return revision
   *            content:
   *              application/json:
   *                schema:
   *                  properties:
   *                    revision:
   *                      $ref: '#/components/schemas/Revision'
   */
  router.get(
    '/:id([0-9a-fA-F]{24})',
    certifySharedPage,
    accessTokenParser([SCOPE.READ.FEATURES.PAGE], { acceptLegacy: true }),
    loginRequired,
    validator.retrieveRevisionById,
    apiV3FormValidator,
    async (req, res) => {
      const revisionId = req.params.id;
      const pageId = req.query.pageId;
      const { isSharedPage } = req;

      try {
        if (await isRefusedPage(pageId, req.user, isSharedPage)) {
          return res.apiv3Err(
            new ErrorV3(
              'Current user is not accessible to this page.',
              'forbidden-page',
            ),
            403,
          );
        }

        const revision = await prisma.revisions.findUnique({
          where: { id: revisionId },
          include: { author: true },
        });

        // The pageId access check above only proves the caller may view the
        // page identified by the query param — it says nothing about the
        // revision fetched by the path param. Without this check, a caller
        // could pair an accessible page's pageId with an arbitrary
        // revisionId to read another page's revision.
        if (!isRevisionOfPage(revision, pageId)) {
          return res.apiv3Err(
            new ErrorV3(
              'Current user is not accessible to this page.',
              'forbidden-page',
            ),
            403,
          );
        }

        if (revision.author != null) {
          revision.author = serializeUserSecurely(revision.author);
        }

        return res.apiv3({ revision });
      } catch (err) {
        const msg = 'Error occurred in getting revision data by id';
        logger.error('Error', err);
        return res.apiv3Err(new ErrorV3(msg, 'failed-to-find-revision'), 500);
      }
    },
  );

  return router;
};
