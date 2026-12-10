import { isErrorV3 } from '@growi/core/dist/models';

/** The code of the first `ErrorV3` an `apiv3` call threw, if any. */
export const firstErrorCode = (errors: unknown): string | undefined => {
  const first: unknown = Array.isArray(errors) ? errors[0] : undefined;
  return isErrorV3(first) ? first.code : undefined;
};
