import {
  type ChangeProposalService,
  createChangeProposalService,
} from '~/features/change-proposal/server';
import type Crowi from '~/server/crowi';

export const createCoreServiceGetter = (
  crowi: Crowi,
): (() => ChangeProposalService) => {
  let service: ChangeProposalService | undefined;
  return () => {
    service ??= createChangeProposalService(crowi);
    return service;
  };
};
