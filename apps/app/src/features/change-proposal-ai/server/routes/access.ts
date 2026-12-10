import type { IUserHasId } from '@growi/core';
import { SCOPE } from '@growi/core/dist/interfaces';
import type { Request, RequestHandler } from 'express';

import type { ApplyTrigger } from '~/features/change-proposal/interfaces';
import type Crowi from '~/server/crowi';
import { accessTokenParser } from '~/server/middlewares/access-token-parser';
import { generateAddActivityMiddleware } from '~/server/middlewares/add-activity';
import { excludeReadOnlyUser } from '~/server/middlewares/exclude-read-only-user';
import loginRequiredFactory from '~/server/middlewares/login-required';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';

import type { HeldDraftService } from '../services/held-draft-service';

export type GetHeldDraftService = () => HeldDraftService;

// Set by loginRequired (strict), which runs before every handler.
export type AuthenticatedRequest<B = unknown> = Request<
  Record<string, string>,
  unknown,
  B
> & {
  user?: IUserHasId;
};

// No aiReadyGuard: the routes work whether or not the AI feature is on (requirement 10.6).
export const readAccessChain = (crowi: Crowi): RequestHandler[] => [
  accessTokenParser([SCOPE.READ.FEATURES.PAGE], { acceptLegacy: true }),
  loginRequiredFactory(crowi),
];

// Order per rules/activity-recording.md: authz before addActivity, validators after it.
export const writeAccessChain = (crowi: Crowi): RequestHandler[] => [
  accessTokenParser([SCOPE.WRITE.FEATURES.PAGE], { acceptLegacy: true }),
  loginRequiredFactory(crowi),
  excludeReadOnlyUser,
  generateAddActivityMiddleware(),
];

// core records CHANGE_PROPOSAL_CREATE on this request's activity.
export const requestTrigger = (res: ApiV3Response): ApplyTrigger => {
  const activityId: unknown = res.locals.activity?._id;
  // addActivity is best-effort; without its id core mints its own activity.
  return typeof activityId === 'string'
    ? { kind: 'request', activityId }
    : { kind: 'background' };
};
