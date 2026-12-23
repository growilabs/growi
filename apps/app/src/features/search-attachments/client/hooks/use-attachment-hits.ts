import { useCallback } from 'react';
import useSWR, { mutate } from 'swr';

import { apiv3Get } from '~/client/util/apiv3-client';

import type { IAttachmentHit } from '../../interfaces/attachment-search';
import type { AttachmentHitsContext, AttachmentHitsState } from '../interfaces';
import { hasErrorCode } from '../utils/api-error-code';

const KEY_PREFIX = '/search/attachments';

type AttachmentHitsKey = readonly [
  typeof KEY_PREFIX,
  string,
  readonly string[],
];

type SearchAttachmentsResponse = {
  enrichments: Record<string, { attachmentHits?: IAttachmentHit[] }>;
};

const isAttachmentHitsKey = (key: unknown): boolean =>
  Array.isArray(key) && key[0] === KEY_PREFIX;

const fetchAttachmentHits = async ([
  path,
  query,
  group,
]: AttachmentHitsKey): Promise<SearchAttachmentsResponse> => {
  const res = await apiv3Get<SearchAttachmentsResponse>(path, {
    q: query,
    pageIds: group.join(','),
  });
  return res.data;
};

export function useAttachmentHits(
  context: AttachmentHitsContext,
  pageId: string,
): AttachmentHitsState {
  const group = context.groupOf.get(pageId);
  const key: AttachmentHitsKey | null =
    group == null ? null : [KEY_PREFIX, context.query, group];

  const {
    data,
    error,
    isValidating,
    mutate: refetch,
  } = useSWR(key, fetchAttachmentHits, {
    shouldRetryOnError: false,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
  });

  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);

  if (key == null) return { status: 'unavailable' };
  if (error != null && !isValidating) {
    return hasErrorCode(error, 'feature_disabled')
      ? { status: 'unavailable' }
      : { status: 'failed', retry };
  }
  if (data != null) {
    return {
      status: 'loaded',
      hits: data.enrichments[pageId]?.attachmentHits ?? [],
    };
  }
  return { status: 'loading' };
}

export async function refreshAttachmentHits(): Promise<void> {
  await mutate(isAttachmentHitsKey, undefined);
}
