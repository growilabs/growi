import useSWR, { type SWRResponse } from 'swr';

import { apiv3Get } from '~/client/util/apiv3-client';

import type { ExtractionFailureEntry } from '../../interfaces/attachment-search';

const FAILURES_PATH = '/admin/attachment-search/failures';

type ExtractionFailures = {
  readonly items: readonly ExtractionFailureEntry[];
  readonly total: number;
};

const fetchFailures = async ([path, limit]: readonly [
  string,
  number,
]): Promise<ExtractionFailures> => {
  const res = await apiv3Get<ExtractionFailures>(path, { limit });
  return res.data;
};

export const useSWRxAttachmentExtractionFailures = (
  limit: number,
): SWRResponse<ExtractionFailures, Error> =>
  useSWR([FAILURES_PATH, limit] as const, fetchFailures, {
    revalidateOnFocus: false,
  });
