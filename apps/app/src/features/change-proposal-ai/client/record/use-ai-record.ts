import type { SWRResponse } from 'swr';
import useSWR from 'swr';

import { apiv3Get } from '~/client/util/apiv3-client';

import type { AiRecordView } from '../../interfaces';
import { isNotFoundError, toError } from '../shared';

export type AiRecordFetchResult =
  | { readonly type: 'found'; readonly record: AiRecordView }
  | { readonly type: 'not-found' };

const fetchRecord = async (endpoint: string): Promise<AiRecordFetchResult> => {
  try {
    const res = await apiv3Get<{ record: AiRecordView }>(endpoint);
    return { type: 'found', record: res.data.record };
  } catch (err) {
    // A proposal whose AI record was never saved answers 404 like a hidden one.
    if (isNotFoundError(err)) {
      return { type: 'not-found' };
    }
    throw toError(err, 'Failed to fetch the AI record');
  }
};

export const useAiRecord = (
  proposalId: string | null,
): SWRResponse<AiRecordFetchResult, Error> =>
  useSWR<AiRecordFetchResult, Error>(
    proposalId == null
      ? null
      : `/change-proposal-ai/records/${encodeURIComponent(proposalId)}`,
    fetchRecord,
  );
