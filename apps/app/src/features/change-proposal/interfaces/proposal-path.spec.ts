import { buildProposalHref } from './proposal-path';

describe('buildProposalHref', () => {
  it('returns the detail page URL under /me/change-proposals', () => {
    expect(buildProposalHref('65f0c0ffee1234567890abcd')).toBe(
      '/me/change-proposals/65f0c0ffee1234567890abcd',
    );
  });
});
