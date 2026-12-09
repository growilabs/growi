// Text parts of user-role messages only
export type UserText = readonly string[];

export const isSpecifiedPage = (
  page: { readonly id: string; readonly path: string },
  text: UserText,
): boolean => {
  throw new Error('not implemented: isSpecifiedPage');
};

// The path itself, or under a specified non-root path
export const isSpecifiedPlacement = (path: string, text: UserText): boolean => {
  throw new Error('not implemented: isSpecifiedPlacement');
};
