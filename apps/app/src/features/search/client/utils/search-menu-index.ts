/** Number of SearchMethodMenuItem entries rendered for the given input (1 when blank, 3 otherwise). */
export const getSearchMethodMenuItemCount = (searchKeyword: string): number =>
  searchKeyword.trim().length === 0 ? 1 : 3;
