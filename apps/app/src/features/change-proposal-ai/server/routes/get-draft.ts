import assert from 'node:assert';
import { ErrorV3 } from '@growi/core/dist/models';
import type { RequestHandler } from 'express';

import { readAccessChain } from '~/features/change-proposal/server';
import type Crowi from '~/server/crowi';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import loggerFactory from '~/utils/logger';

import type { AuthenticatedRequest, GetHeldDraftService } from './access';
import { respondWithDraftError } from './respond-with-draft-error';

const logger = loggerFactory(
  'growi:features:change-proposal-ai:routes:get-draft',
);

/**
 * @swagger
 *
 *    /change-proposal-ai/drafts/{id}:
 *      get:
 *        tags: [ChangeProposalAi]
 *        summary: Get a held change proposal draft made in the AI chat
 *        description: >
 *          Returns the draft, its operations with their proposed bodies, the reasons it
 *          was held and the narrower pages the AI read. Only the requester gets it; a
 *          missing, malformed or another user's draft gets one identical 404. Works
 *          whether or not GROWI AI is enabled. Requires the `read:features:page` scope.
 *        parameters:
 *          - name: id
 *            in: path
 *            required: true
 *            schema:
 *              type: string
 *        responses:
 *          200:
 *            description: The draft
 *            content:
 *              application/json:
 *                schema:
 *                  type: object
 *                  properties:
 *                    draft:
 *                      type: object
 *          403:
 *            description: Not authenticated or insufficient scope
 *          404:
 *            description: Not found (code notfound)
 */
export const getDraftRouteHandlersFactory = (
  crowi: Crowi,
  getService: GetHeldDraftService,
): RequestHandler[] => [
  ...readAccessChain(crowi),
  // No id validator: a malformed id must look exactly like a missing one.
  async (req: AuthenticatedRequest, res: ApiV3Response) => {
    const { user } = req;
    assert(user != null, 'ensured by loginRequired');
    try {
      const result = await getService().getDraft(req.params.id, user);
      if (!result.ok) {
        return respondWithDraftError(res, result.error);
      }
      return res.apiv3({ draft: result.value });
    } catch (err) {
      logger.error({ err }, 'Failed to get a held draft');
      return res.apiv3Err(
        new ErrorV3('Failed to get the draft', 'get-failed'),
        500,
      );
    }
  },
];
