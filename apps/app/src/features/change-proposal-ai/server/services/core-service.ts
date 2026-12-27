import type { IUserHasId } from '@growi/core';

import {
  type ChangeProposalService,
  createChangeProposalService,
} from '~/features/change-proposal/server';
import type Crowi from '~/server/crowi';
import loggerFactory from '~/utils/logger';

const logger = loggerFactory(
  'growi:features:change-proposal-ai:services:core-service',
);

export const createCoreServiceGetter = (
  crowi: Crowi,
): (() => ChangeProposalService) => {
  let service: ChangeProposalService | undefined;
  return () => {
    service ??= createChangeProposalService(crowi);
    return service;
  };
};

type ProposalView = Extract<
  Awaited<ReturnType<ChangeProposalService['getForViewer']>>,
  { ok: true }
>['value'];

// The proposal already exists, so a failed read-back is logged and never thrown.
export const readBackProposal = async (
  coreService: ChangeProposalService,
  proposalId: string,
  viewer: IUserHasId,
): Promise<ProposalView | null> => {
  const view = await coreService
    .getForViewer(proposalId, viewer)
    .catch((err) => {
      logger.error(`Failed to read back proposal ${proposalId}`, err);
      return null;
    });
  if (view == null) {
    return null;
  }
  if (!view.ok) {
    logger.error(
      `Failed to read back proposal ${proposalId}: ${view.error.code}`,
    );
    return null;
  }
  return view.value;
};
