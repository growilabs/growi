import express, { type Router } from 'express';

import type { ChangeProposalService } from '~/features/change-proposal/server';
import type Crowi from '~/server/crowi';

import { createCoreServiceGetter } from '../services/core-service';
import {
  createHeldDraftService,
  type HeldDraftService,
} from '../services/held-draft-service';
import { cancelDraftRouteHandlersFactory } from './cancel-draft';
import { confirmDraftRouteHandlersFactory } from './confirm-draft';
import { getDraftRouteHandlersFactory } from './get-draft';
import { getRecordRouteHandlersFactory } from './get-record';

export type ChangeProposalAiRouterDeps = {
  // Tests inject a core service built with their own applier, or a mock.
  readonly coreService?: ChangeProposalService;
};

/**
 * Router mounted at /_api/v3/change-proposal-ai. The held-draft service and the core
 * service under it are built on the first request, as core's router does.
 * No aiReadyGuard: the routes work whether or not the AI feature is on (requirement 10.6).
 */
export const createChangeProposalAiRouter = (
  crowi: Crowi,
  deps: ChangeProposalAiRouterDeps = {},
): Router => {
  const { coreService } = deps;
  const getCoreService =
    coreService == null ? createCoreServiceGetter(crowi) : () => coreService;
  let heldDraftService: HeldDraftService | undefined;
  const getHeldDraftService = (): HeldDraftService => {
    heldDraftService ??= createHeldDraftService({
      coreService: getCoreService(),
    });
    return heldDraftService;
  };

  const router = express.Router();
  router.get(
    '/drafts/:id',
    getDraftRouteHandlersFactory(crowi, getHeldDraftService),
  );
  router.post(
    '/drafts/:id/confirm',
    confirmDraftRouteHandlersFactory(crowi, getHeldDraftService),
  );
  router.post(
    '/drafts/:id/cancel',
    cancelDraftRouteHandlersFactory(crowi, getHeldDraftService),
  );
  router.get('/records/:proposalId', getRecordRouteHandlersFactory(crowi));
  return router;
};
