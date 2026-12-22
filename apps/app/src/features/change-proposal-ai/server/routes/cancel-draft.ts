import assert from 'node:assert';
import { ErrorV3 } from '@growi/core/dist/models';
import type { RequestHandler } from 'express';

import { writeAccessChain } from '~/features/change-proposal/server';
import type Crowi from '~/server/crowi';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import loggerFactory from '~/utils/logger';

import type { AuthenticatedRequest, GetHeldDraftService } from './access';
import { respondWithDraftError } from './respond-with-draft-error';

const logger = loggerFactory(
  'growi:features:change-proposal-ai:routes:cancel-draft',
);

/**
 * @swagger
 *
 *    /change-proposal-ai/drafts/{id}/cancel:
 *      post:
 *        tags: [ChangeProposalAi]
 *        summary: Cancel a held change proposal draft
 *        description: >
 *          The draft never becomes a change proposal afterwards. Only the requester may
 *          cancel; anyone else gets the same 404 as a missing id. Works whether or not
 *          GROWI AI is enabled. Requires the `write:features:page` scope.
 *        parameters:
 *          - name: id
 *            in: path
 *            required: true
 *            schema:
 *              type: string
 *        responses:
 *          200:
 *            description: Cancelled
 *            content:
 *              application/json:
 *                schema:
 *                  type: object
 *          400:
 *            description: A read-only user
 *          403:
 *            description: Not authenticated or insufficient scope
 *          404:
 *            description: Not found (code notfound)
 *          409:
 *            description: The draft is no longer held (code not_held)
 */
export const cancelDraftRouteHandlersFactory = (
  crowi: Crowi,
  getService: GetHeldDraftService,
): RequestHandler[] => [
  ...writeAccessChain(crowi),
  // A successful cancel records no activity; a failed one stays as ACTION_UNSETTLED.
  async (req: AuthenticatedRequest, res: ApiV3Response) => {
    const { user } = req;
    assert(user != null, 'ensured by loginRequired');
    try {
      const result = await getService().cancelDraft(req.params.id, user);
      if (!result.ok) {
        return respondWithDraftError(res, result.error);
      }
      return res.apiv3({});
    } catch (err) {
      logger.error({ err }, 'Failed to cancel a held draft');
      return res.apiv3Err(
        new ErrorV3('Failed to cancel the draft', 'cancel-failed'),
        500,
      );
    }
  },
];
