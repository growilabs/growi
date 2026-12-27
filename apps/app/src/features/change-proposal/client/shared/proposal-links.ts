export { buildProposalHref } from '../../interfaces/proposal-path';

const SHORT_ID_LENGTH = 8;

export const formatProposalShortId = (proposalId: string): string =>
  `#${proposalId.slice(-SHORT_ID_LENGTH)}`;
