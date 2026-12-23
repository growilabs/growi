/**
 * @param rejection what apiv3 clients reject with: the `errors` array of the response body
 * @returns the string `code` of each error, in order; empty when the rejection is not such an array
 */
export const errorCodesOf = (rejection: unknown): string[] => {
  if (!Array.isArray(rejection)) {
    return [];
  }
  return rejection.flatMap((error) =>
    typeof error === 'object' &&
    error != null &&
    'code' in error &&
    typeof error.code === 'string'
      ? [error.code]
      : [],
  );
};

export const hasErrorCode = (rejection: unknown, code: string): boolean =>
  errorCodesOf(rejection).includes(code);
