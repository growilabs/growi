import type { ChangeProposalService } from '~/features/change-proposal/server';
import type Crowi from '~/server/crowi';

export const createCoreServiceGetter = (
  crowi: Crowi,
): (() => ChangeProposalService) => {
  throw new Error('not implemented: createCoreServiceGetter');
};
