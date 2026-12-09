import { useCallback } from 'react';
import type { SWRResponse } from 'swr';
import useSWR from 'swr';

import { apiv3Get, apiv3Post } from '~/client/util/apiv3-client';

import type {
  ConfirmDraftRequest,
  ConfirmDraftResult,
  HeldDraftView,
} from '../../interfaces';
import {
  type ActionResult,
  firstApiError,
  isNotFoundError,
  toCodeFailure,
  toError,
  useRequestRunner,
} from '../shared';

export type HeldDraftFetchResult =
  | { readonly type: 'found'; readonly draft: HeldDraftView }
  | { readonly type: 'not-found' };

export type ConfirmDraftFailure = {
  readonly code?: string;
  // target_unavailable / base_revision_changed: the operation core refused
  readonly operationKey?: string;
  // needs_reconfirmation: the list to show and acknowledge again
  readonly narrowerReadPages?: HeldDraftView['narrowerReadPages'];
};

export type UseHeldDraft = SWRResponse<HeldDraftFetchResult, Error> & {
  readonly isMutating: boolean;
  readonly confirm: (
    request: ConfirmDraftRequest,
  ) => Promise<ActionResult<ConfirmDraftResult, ConfirmDraftFailure>>;
  readonly cancel: () => Promise<
    ActionResult<void, { readonly code?: string }>
  >;
};

const endpointOf = (draftId: string): string =>
  `/change-proposal-ai/drafts/${encodeURIComponent(draftId)}`;

const fetchDraft = async (endpoint: string): Promise<HeldDraftFetchResult> => {
  try {
    const res = await apiv3Get<{ draft: HeldDraftView }>(endpoint);
    return { type: 'found', draft: res.data.draft };
  } catch (err) {
    if (isNotFoundError(err)) {
      return { type: 'not-found' };
    }
    throw toError(err, 'Failed to fetch the held draft');
  }
};

const toConfirmFailure = (err: unknown): ConfirmDraftFailure => {
  const apiError = firstApiError(err);
  const args: {
    operationKey?: unknown;
    narrowerReadPages?: unknown;
  } = apiError?.args ?? {};
  return {
    ...toCodeFailure(err),
    ...(typeof args.operationKey === 'string'
      ? { operationKey: args.operationKey }
      : {}),
    ...(Array.isArray(args.narrowerReadPages)
      ? { narrowerReadPages: args.narrowerReadPages }
      : {}),
  };
};

export const useHeldDraft = (draftId: string | null): UseHeldDraft => {
  const swr = useSWR<HeldDraftFetchResult, Error>(
    draftId == null ? null : endpointOf(draftId),
    fetchDraft,
  );
  const { mutate } = swr;
  const refetch = useCallback(() => mutate(), [mutate]);
  const { isMutating, run } = useRequestRunner(refetch);

  const post = useCallback(
    async <T>(action: string, body: object): Promise<T> => {
      if (draftId == null) {
        throw new Error('No held draft to act on');
      }
      const res = await apiv3Post<T>(`${endpointOf(draftId)}/${action}`, body);
      return res.data;
    },
    [draftId],
  );

  const confirm = useCallback(
    (request: ConfirmDraftRequest) =>
      run(
        async () =>
          (await post<{ result: ConfirmDraftResult }>('confirm', request))
            .result,
        toConfirmFailure,
      ),
    [run, post],
  );

  const cancel = useCallback(
    () =>
      run(async () => {
        await post('cancel', {});
      }, toCodeFailure),
    [run, post],
  );

  return { ...swr, isMutating, confirm, cancel };
};
