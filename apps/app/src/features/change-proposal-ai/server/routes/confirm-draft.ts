import assert from 'node:assert';
import { ErrorV3 } from '@growi/core/dist/models';
import type { RequestHandler } from 'express';
import { body } from 'express-validator';

import {
  requestTrigger,
  writeAccessChain,
} from '~/features/change-proposal/server';
import type Crowi from '~/server/crowi';
import { apiV3FormValidator } from '~/server/middlewares/apiv3-form-validator';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import loggerFactory from '~/utils/logger';

import type { ConfirmDraftRequest } from '../../interfaces';
import { MAX_LEDGER_ENTRIES } from '../models/chat-read-ledger';
import type { AuthenticatedRequest, GetHeldDraftService } from './access';
import { respondWithDraftError } from './respond-with-draft-error';

const logger = loggerFactory(
  'growi:features:change-proposal-ai:routes:confirm-draft',
);

// Bounds the body only; a draft holds far fewer operations.
const MAX_LIST_LENGTH = 100;
const MAX_KEY_LENGTH = 100;
const MAX_PARENT_PATH_LENGTH = 1000;

type ConfirmDraftBody = {
  includeOperationKeys: string[];
  placements?: { operationKey: string; parentPath: string }[];
  acknowledgedNarrowerReads?: { pageIds: string[] };
};

// isString() runs first on every leaf so objects such as { $ne: null } never pass.
// An empty selection passes here and is answered as invalid_selection by the service.
const validator = [
  body('includeOperationKeys')
    .isArray({ max: MAX_LIST_LENGTH })
    .withMessage('includeOperationKeys must be an array of operation keys'),
  body('includeOperationKeys.*')
    .isString()
    .bail()
    .isLength({ min: 1, max: MAX_KEY_LENGTH })
    .withMessage('includeOperationKeys must hold operation keys'),
  body('placements')
    .optional()
    .isArray({ max: MAX_LIST_LENGTH })
    .withMessage('placements must be an array'),
  body('placements.*')
    .custom(
      (value) =>
        typeof value === 'object' && value != null && !Array.isArray(value),
    )
    .withMessage('placements must hold objects'),
  body('placements.*.operationKey')
    .isString()
    .bail()
    .isLength({ min: 1, max: MAX_KEY_LENGTH })
    .withMessage('placements must name an operation key'),
  body('placements.*.parentPath')
    .isString()
    .bail()
    .isLength({ min: 1, max: MAX_PARENT_PATH_LENGTH })
    .withMessage('placements must name a parent path'),
  body('acknowledgedNarrowerReads')
    .optional()
    .custom(
      (value) =>
        typeof value === 'object' && value != null && !Array.isArray(value),
    )
    .withMessage('acknowledgedNarrowerReads must be an object'),
  // A draft names at most the pages its read record holds.
  body('acknowledgedNarrowerReads.pageIds')
    .if(body('acknowledgedNarrowerReads').exists())
    .isArray({ max: MAX_LEDGER_ENTRIES })
    .withMessage(
      'acknowledgedNarrowerReads.pageIds must be an array of page ids',
    ),
  body('acknowledgedNarrowerReads.pageIds.*')
    .isString()
    .bail()
    .isMongoId()
    .withMessage('acknowledgedNarrowerReads.pageIds must hold page ids'),
];

// Copies only the declared fields so nothing else from the body reaches the service.
const toConfirmRequest = (input: ConfirmDraftBody): ConfirmDraftRequest => ({
  includeOperationKeys: [...input.includeOperationKeys],
  ...(input.placements == null
    ? {}
    : {
        placements: input.placements.map(({ operationKey, parentPath }) => ({
          operationKey,
          parentPath,
        })),
      }),
  ...(input.acknowledgedNarrowerReads == null
    ? {}
    : {
        acknowledgedNarrowerReads: {
          pageIds: [...input.acknowledgedNarrowerReads.pageIds],
        },
      }),
});

/**
 * @swagger
 *
 *    /change-proposal-ai/drafts/{id}/confirm:
 *      post:
 *        tags: [ChangeProposalAi]
 *        summary: Create a change proposal from a held draft
 *        description: >
 *          Creates a change proposal (entry ai-chat) from the chosen operations of the
 *          caller's held draft, with creates optionally moved under a chosen parent. The
 *          audience of the pages the AI read is checked again first; when it finds a
 *          narrower page that acknowledgedNarrowerReads.pageIds does not name, the new
 *          list is saved and returned instead of creating. Only the requester may confirm; anyone
 *          else gets the same 404 as a missing id. Works whether or not GROWI AI is
 *          enabled. Requires the `write:features:page` scope.
 *        parameters:
 *          - name: id
 *            in: path
 *            required: true
 *            schema:
 *              type: string
 *        requestBody:
 *          required: true
 *          content:
 *            application/json:
 *              schema:
 *                type: object
 *                required: [includeOperationKeys]
 *                properties:
 *                  includeOperationKeys:
 *                    type: array
 *                    maxItems: 100
 *                    items:
 *                      type: string
 *                  placements:
 *                    type: array
 *                    maxItems: 100
 *                    items:
 *                      type: object
 *                      required: [operationKey, parentPath]
 *                      properties:
 *                        operationKey:
 *                          type: string
 *                        parentPath:
 *                          type: string
 *                  acknowledgedNarrowerReads:
 *                    type: object
 *                    description: >
 *                      Present only when the requester acknowledged the narrower reads on
 *                      screen; pageIds are the ids of the pages listed there (empty when
 *                      none were listed)
 *                    required: [pageIds]
 *                    properties:
 *                      pageIds:
 *                        type: array
 *                        maxItems: 2000
 *                        items:
 *                          type: string
 *        responses:
 *          200:
 *            description: The created change proposal
 *            content:
 *              application/json:
 *                schema:
 *                  type: object
 *                  properties:
 *                    result:
 *                      type: object
 *                      properties:
 *                        proposalId:
 *                          type: string
 *          400:
 *            description: >
 *              Invalid request body (code validation_failed), a read-only user, a draft
 *              held for an incomplete read record without the acknowledgement
 *              (acknowledgement_required), an invalid
 *              selection (invalid_selection), or core refused the creation
 *              (input_rejected with args.detail, feature_disabled, daily_limit_reached
 *              with args.max)
 *          403:
 *            description: Not authenticated, insufficient scope, or the user may not create change proposals (code user_not_allowed)
 *          404:
 *            description: Not found (code notfound)
 *          409:
 *            description: >
 *              The draft is no longer held (not_held), narrower reads the request did not
 *              acknowledge were found (needs_reconfirmation with args.narrowerReadPages),
 *              a target page is not
 *              available or changed (target_unavailable, base_revision_changed, with
 *              args.operationKey), or the original change proposal changed
 *              (based_on_unavailable, based_on_operation_not_eligible)
 *          500:
 *            description: An unexpected error (code core_unexpected_error)
 */
export const confirmDraftRouteHandlersFactory = (
  crowi: Crowi,
  getService: GetHeldDraftService,
): RequestHandler[] => [
  ...writeAccessChain(crowi),
  ...validator,
  apiV3FormValidator,
  async (req: AuthenticatedRequest<ConfirmDraftBody>, res: ApiV3Response) => {
    const { user } = req;
    assert(user != null, 'ensured by loginRequired');
    try {
      // core settles the activity before it returns — see rules/activity-recording.md.
      const result = await getService().confirmDraft(
        req.params.id,
        user,
        toConfirmRequest(req.body),
        {
          ip: req.ip,
          endpoint: req.originalUrl,
          trigger: requestTrigger(res),
        },
      );
      if (!result.ok) {
        return respondWithDraftError(res, result.error);
      }
      return res.apiv3({ result: result.value });
    } catch (err) {
      logger.error({ err }, 'Failed to confirm a held draft');
      return res.apiv3Err(
        new ErrorV3('Failed to confirm the draft', 'confirm-failed'),
        500,
      );
    }
  },
];
