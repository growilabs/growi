// The detail page route is owned by change-proposal-viewer; build every link here, never inline the URL.
export const buildProposalHref = (proposalId: string): string =>
  `/me/change-proposals/${proposalId}`;
