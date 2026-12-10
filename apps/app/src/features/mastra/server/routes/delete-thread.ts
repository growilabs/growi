import type { IUserHasId } from '@growi/core';
import { SCOPE } from '@growi/core/dist/interfaces';
import { ErrorV3 } from '@growi/core/dist/models';
import type { Request, RequestHandler } from 'express';
import { param, type ValidationChain } from 'express-validator';
import { isHttpError } from 'http-errors';

import {
  deleteLedger,
  markThreadDeleted,
} from '~/features/change-proposal-ai/server';
import type Crowi from '~/server/crowi';
import { accessTokenParser } from '~/server/middlewares/access-token-parser';
import { apiV3FormValidator } from '~/server/middlewares/apiv3-form-validator';
import loginRequiredFactory from '~/server/middlewares/login-required';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import loggerFactory from '~/utils/logger';

import { mastra } from '../services/mastra-modules';

const logger = loggerFactory('growi:routes:apiv3:mastra:delete-thread');

type DeleteThreadHandlersFactory = (crowi: Crowi) => RequestHandler[];

type ReqParams = {
  threadId: string;
};

type Req = Request<ReqParams, Response, undefined> & {
  user: IUserHasId;
};

// The thread is already gone, so a failure here only leaves stale records and
// must not change the delete response. The two steps are independent.
const cleanUpChangeProposalRecords = async (
  threadId: string,
): Promise<void> => {
  const results = await Promise.allSettled([
    deleteLedger(threadId),
    markThreadDeleted(threadId, new Date()),
  ]);
  for (const result of results) {
    if (result.status === 'rejected') {
      logger.error(
        { threadId, err: result.reason },
        'Failed to clean up change proposal records of a deleted thread',
      );
    }
  }
};

export const deleteThreadHandlersFactory: DeleteThreadHandlersFactory = (
  crowi,
) => {
  const loginRequiredStrictly = loginRequiredFactory(crowi);

  const validator: ValidationChain[] = [
    param('threadId').isUUID().withMessage('threadId is required'),
  ];

  return [
    accessTokenParser([SCOPE.WRITE.FEATURES.AI], {
      acceptLegacy: true,
    }),
    loginRequiredStrictly,
    ...validator,
    apiV3FormValidator,
    async (req: Req, res: ApiV3Response) => {
      const { threadId } = req.params;

      try {
        const growiAgent = mastra.getAgent('growiAgent');
        const memory = await growiAgent.getMemory();
        if (memory == null) {
          return res.apiv3Err(
            new ErrorV3('Mastra Memory is not available'),
            500,
          );
        }

        const thread = await memory.getThreadById({ threadId });
        if (thread == null) {
          return res.apiv3Err(new ErrorV3('Thread not found'), 404);
        }

        if (thread.resourceId !== req.user._id.toString()) {
          return res.apiv3Err(
            new ErrorV3('Users cannot delete threads created by others'),
            403,
          );
        }

        await memory.deleteThread(threadId);
        await cleanUpChangeProposalRecords(threadId);

        return res.apiv3({
          deletedThreadId: threadId,
        });
      } catch (err) {
        logger.error(err);

        if (isHttpError(err)) {
          return res.apiv3Err(new ErrorV3(err.message), err.status);
        }

        return res.apiv3Err(new ErrorV3('Failed to delete thread'));
      }
    },
  ];
};
