import { type ErrorV3, isErrorV3 } from '@growi/core/dist/models';

export type ActionResult<T, E = { readonly code?: string }> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

// apiv3-client rejects with the response's `errors` array, not an Error, and drops the HTTP status.
export const firstApiError = (err: unknown): ErrorV3 | undefined =>
  Array.isArray(err) ? err.find((item) => isErrorV3(item)) : undefined;

export const isNotFoundError = (err: unknown): boolean =>
  firstApiError(err)?.code === 'notfound';

export const toError = (err: unknown, fallbackMessage: string): Error => {
  if (err instanceof Error) {
    return err;
  }
  return new Error(firstApiError(err)?.message ?? fallbackMessage);
};
