import { useCallback } from 'react';
import type { SWRResponse } from 'swr';
import useSWR from 'swr';

import { apiv3Get, apiv3Post, apiv3Put } from '~/client/util/apiv3-client';
import type {
  ApplyResult,
  ChangeProposalView,
  RevertResult,
} from '~/features/change-proposal/interfaces';

import {
  type ActionResult,
  isNotFoundError,
  toCodeFailure,
  toError,
  useRequestRunner,
} from '../shared';

export type ChangeProposalFetchResult =
  | { readonly type: 'found'; readonly proposal: ChangeProposalView }
  | { readonly type: 'not-found' };

type Failure = { readonly code?: string };

export type UseChangeProposal = SWRResponse<
  ChangeProposalFetchResult,
  Error
> & {
  readonly isMutating: boolean;
  // Without keys, every pending operation is approved.
  readonly approve: (
    operationKeys?: readonly string[],
  ) => Promise<ActionResult<ApplyResult, Failure>>;
  readonly skip: (
    operationKeys: readonly string[],
  ) => Promise<ActionResult<void, Failure>>;
  readonly discard: () => Promise<ActionResult<void, Failure>>;
  // Without keys, every revertible operation is reverted.
  readonly revert: (
    operationKeys?: readonly string[],
  ) => Promise<ActionResult<RevertResult, Failure>>;
  readonly setPerPageNotifications: (
    enabled: boolean,
  ) => Promise<ActionResult<void, Failure>>;
};

const endpointOf = (proposalId: string): string =>
  `/change-proposals/${encodeURIComponent(proposalId)}`;

const keysBody = (operationKeys: readonly string[] | undefined) =>
  operationKeys == null ? {} : { operationKeys };

const fetchProposal = async ([, proposalId]: readonly [
  string,
  string,
]): Promise<ChangeProposalFetchResult> => {
  try {
    const res = await apiv3Get<{ proposal?: ChangeProposalView }>(
      endpointOf(proposalId),
    );
    return res.data.proposal == null
      ? { type: 'not-found' }
      : { type: 'found', proposal: res.data.proposal };
  } catch (err) {
    if (isNotFoundError(err)) {
      return { type: 'not-found' };
    }
    throw toError(err, 'Failed to fetch the change proposal');
  }
};

/**
 * The requester's view of a Change Proposal from core, with the requester's actions.
 * The viewer's store is not a dependency this feature may use, and reusing only its
 * `/change-proposals/:id` key would let two fetchers write one cache entry, which
 * breaks silently once either shape changes; so the key is this feature's own.
 */
export const useChangeProposal = (
  proposalId: string | null,
): UseChangeProposal => {
  const swr = useSWR<ChangeProposalFetchResult, Error>(
    proposalId == null ? null : ['change-proposal-ai/proposal', proposalId],
    fetchProposal,
  );
  const { mutate } = swr;
  const refetch = useCallback(() => mutate(), [mutate]);
  const { isMutating, run } = useRequestRunner(refetch);

  const post = useCallback(
    async <T>(action: string, body: object): Promise<T> => {
      if (proposalId == null) {
        throw new Error('No change proposal to act on');
      }
      const res = await apiv3Post<T>(
        `${endpointOf(proposalId)}/${action}`,
        body,
      );
      return res.data;
    },
    [proposalId],
  );

  const approve = useCallback(
    (operationKeys?: readonly string[]) =>
      run(
        async () =>
          (
            await post<{ result: ApplyResult }>(
              'approve',
              keysBody(operationKeys),
            )
          ).result,
        toCodeFailure,
      ),
    [run, post],
  );

  const skip = useCallback(
    (operationKeys: readonly string[]) =>
      run(async () => {
        await post('skip', { operationKeys });
      }, toCodeFailure),
    [run, post],
  );

  const discard = useCallback(
    () =>
      run(async () => {
        await post('discard', {});
      }, toCodeFailure),
    [run, post],
  );

  const revert = useCallback(
    (operationKeys?: readonly string[]) =>
      run(
        async () =>
          (
            await post<{ result: RevertResult }>(
              'revert',
              keysBody(operationKeys),
            )
          ).result,
        toCodeFailure,
      ),
    [run, post],
  );

  const setPerPageNotifications = useCallback(
    (enabled: boolean) =>
      run(async () => {
        if (proposalId == null) {
          throw new Error('No change proposal to act on');
        }
        await apiv3Put(`${endpointOf(proposalId)}/per-page-notifications`, {
          enabled,
        });
      }, toCodeFailure),
    [run, proposalId],
  );

  return {
    ...swr,
    isMutating,
    approve,
    skip,
    discard,
    revert,
    setPerPageNotifications,
  };
};
