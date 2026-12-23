import assert from 'node:assert';
import { ErrorV3 } from '@growi/core/dist/models';
import type { RequestHandler } from 'express';

import { readAccessChain } from '~/features/change-proposal/server';
import type Crowi from '~/server/crowi';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import loggerFactory from '~/utils/logger';

import { getAiRecordForRequester } from '../services/ai-record-service';
import type { AuthenticatedRequest } from './access';
import { notFound } from './respond-with-draft-error';

const logger = loggerFactory(
  'growi:features:change-proposal-ai:routes:get-record',
);

/**
 * @swagger
 *
 *    /change-proposal-ai/records/{proposalId}:
 *      get:
 *        tags: [ChangeProposalAi]
 *        summary: Get the AI record of a change proposal made in the AI chat
 *        description: >
 *          Returns the AI's summary, the model label, the chat thread (and whether it
 *          was deleted) and the pages the AI read that the caller may view now. Only the
 *          requester gets it; another user, a proposal without an AI record and a
 *          malformed id get one identical 404. Works whether or not GROWI AI is enabled.
 *          Requires the `read:features:page` scope.
 *        parameters:
 *          - name: proposalId
 *            in: path
 *            required: true
 *            schema:
 *              type: string
 *        responses:
 *          200:
 *            description: The AI record
 *            content:
 *              application/json:
 *                schema:
 *                  type: object
 *                  properties:
 *                    record:
 *                      type: object
 *          403:
 *            description: Not authenticated or insufficient scope
 *          404:
 *            description: Not found (code notfound)
 */
export const getRecordRouteHandlersFactory = (
  crowi: Crowi,
): RequestHandler[] => [
  ...readAccessChain(crowi),
  // No id validator: a malformed id must look exactly like a missing one.
  async (req: AuthenticatedRequest, res: ApiV3Response) => {
    const { user } = req;
    assert(user != null, 'ensured by loginRequired');
    try {
      const result = await getAiRecordForRequester(req.params.proposalId, user);
      if (!result.ok) {
        return res.apiv3Err(notFound(), 404);
      }
      return res.apiv3({ record: result.value });
    } catch (err) {
      logger.error({ err }, 'Failed to get an AI record');
      return res.apiv3Err(
        new ErrorV3('Failed to get the AI record', 'get-failed'),
        500,
      );
    }
  },
];
