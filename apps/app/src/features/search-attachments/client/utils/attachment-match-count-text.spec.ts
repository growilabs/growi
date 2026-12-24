import { attachmentMatchCountText } from './attachment-match-count-text';

const t = (key: string, options: { count: number }): string =>
  `${key} ${options.count}`;

describe('attachmentMatchCountText', () => {
  it('uses the exact-count wording when the hits are complete', () => {
    expect(attachmentMatchCountText({ count: 3, isLowerBound: false }, t)).toBe(
      'search_result.attachment_search.count_exact 3',
    );
  });

  it('shows the "at least" wording when the hits reached the per-page limit', () => {
    expect(attachmentMatchCountText({ count: 20, isLowerBound: true }, t)).toBe(
      'search_result.attachment_search.count_at_least 20',
    );
  });
});
