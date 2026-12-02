import { isPartialCoverage } from './page-read-budget';

describe('isPartialCoverage', () => {
  it('is false once the last body read reached the end of the page', () => {
    expect(
      isPartialCoverage({ limit: 100, used: 40, lastBodyHasMore: false }),
    ).toBe(false);
  });

  it('is false for a page that ends exactly at the limit', () => {
    expect(
      isPartialCoverage({ limit: 100, used: 100, lastBodyHasMore: false }),
    ).toBe(false);
  });

  it('is true when the last body read left more of the page unread', () => {
    expect(
      isPartialCoverage({ limit: 100, used: 100, lastBodyHasMore: true }),
    ).toBe(true);
  });

  it('is true when no body was read, even with budget left', () => {
    expect(isPartialCoverage({ limit: 100, used: 20 })).toBe(true);
  });
});
