import { useCallback, useState } from 'react';

import { type ActionResult, firstApiError } from './api-errors';

export type RequestRunner = {
  readonly isMutating: boolean;
  // Runs the request, maps a rejection to its API error, and refetches afterwards
  // whether or not the request succeeded, so the view follows the server's state.
  readonly run: <T, E>(
    request: () => Promise<T>,
    toFailure: (err: unknown) => E,
  ) => Promise<ActionResult<T, E>>;
};

export const toCodeFailure = (err: unknown): { readonly code?: string } => {
  const code = firstApiError(err)?.code;
  return code == null ? {} : { code };
};

export const useRequestRunner = (
  refetch: () => Promise<unknown>,
): RequestRunner => {
  const [inFlight, setInFlight] = useState(0);

  const run = useCallback(
    async <T, E>(
      request: () => Promise<T>,
      toFailure: (err: unknown) => E,
    ): Promise<ActionResult<T, E>> => {
      setInFlight((count) => count + 1);
      try {
        return { ok: true, value: await request() };
      } catch (err) {
        return { ok: false, error: toFailure(err) };
      } finally {
        // A failed refetch shows through the SWR error, never replaces the result.
        await refetch().catch(() => undefined);
        setInFlight((count) => count - 1);
      }
    },
    [refetch],
  );

  return { isMutating: inFlight > 0, run };
};
