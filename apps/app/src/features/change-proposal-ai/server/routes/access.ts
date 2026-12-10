import type { IUserHasId } from '@growi/core';
import type { Request } from 'express';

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
