import { getSearchMethodMenuItemCount } from './search-menu-index';

describe('getSearchMethodMenuItemCount', () => {
  it('returns 1 for an empty input', () => {
    expect(getSearchMethodMenuItemCount('')).toBe(1);
  });

  it('returns 1 for a whitespace-only input', () => {
    expect(getSearchMethodMenuItemCount('   ')).toBe(1);
  });

  it('returns 3 when a keyword is entered', () => {
    expect(getSearchMethodMenuItemCount('growi')).toBe(3);
  });
});
