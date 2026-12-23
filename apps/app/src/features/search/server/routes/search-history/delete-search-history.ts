import assert from 'node:assert';
import { type IUserHasId, SCOPE } from '@growi/core/dist/interfaces';
import { ErrorV3 } from '@growi/core/dist/models';
import type { Request, RequestHandler } from 'express';
import { param } from 'express-validator';

import type Crowi from '~/server/crowi';
import { accessTokenParser } from '~/server/middlewares/access-token-parser';
import { apiV3FormValidator } from '~/server/middlewares/apiv3-form-validator';
import loginRequiredFactory from '~/server/middlewares/login-required';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import loggerFactory from '~/utils/logger';

import { removeSearchHistory } from '../../services/search-history';

const logger = loggerFactory('growi:features:search:search-history');

type Req = Request<{ id: string }> & { user?: IUserHasId };

const validator = [param('id').isMongoId()];

/**
 * @swagger
 *
 *    /search-history/{id}:
 *      delete:
 *        tags: [SearchHistory]
 *        summary: Remove one of the search histories of the logged-in user
 *        description: Authentication requires a token with scope `write:features:page`.
 *        parameters:
 *          - name: id
 *            in: path
 *            required: true
 *            schema:
 *              type: string
 *        responses:
 *          200:
 *            description: The history item was removed
 *            content:
 *              application/json:
 *                schema:
 *                  type: object
 *          400:
 *            description: The id is not a valid identifier
 *          404:
 *            description: No history item with the id belongs to the user
 */
export const deleteSearchHistoryHandlersFactory = (
  crowi: Crowi,
): RequestHandler[] => {
  const loginRequired = loginRequiredFactory(crowi, false);

  return [
    // biome-ignore lint/suspicious/noTsIgnore: Scope type causes "Type instantiation is excessively deep" with tsgo
    // @ts-ignore
    accessTokenParser([SCOPE.WRITE.FEATURES.PAGE], { acceptLegacy: true }),
    loginRequired,
    // No excludeReadOnlyUser: this changes only the user's own histories, not page content (see search-history design.md).
    ...validator,
    apiV3FormValidator,
    // No addActivity: this removes only the user's own private history and touches no shared content (see search-history design.md).
    async (req: Req, res: ApiV3Response) => {
      const { user } = req;
      assert(
        user != null,
        'user is required (ensured by loginRequired middleware)',
      );

      try {
        const removed = await removeSearchHistory(
          user._id.toString(),
          req.params.id,
        );
        if (!removed) {
          return res.apiv3Err(
            new ErrorV3('Search history not found', 'search-history-not-found'),
            404,
          );
        }
        return res.apiv3({});
      } catch (err) {
        logger.error({ err }, 'Error in DELETE /search-history/:id');
        return res.apiv3Err(
          new ErrorV3(
            'Failed to remove search history',
            'failed-to-remove-search-history',
          ),
          500,
        );
      }
    },
  ];
};
