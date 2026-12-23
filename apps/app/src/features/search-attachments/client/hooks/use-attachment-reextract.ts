import { useCallback, useState } from 'react';

import { apiv3Post } from '~/client/util/apiv3-client';

import {
  type ReextractResult,
  toReextractErrorResult,
  toReextractSuccessResult,
} from '../utils/reextract-result';

export const useAttachmentReextract = (): {
  readonly trigger: (attachmentId: string) => Promise<ReextractResult>;
  readonly isMutating: boolean;
} => {
  const [isMutating, setIsMutating] = useState(false);

  const trigger = useCallback(
    async (attachmentId: string): Promise<ReextractResult> => {
      setIsMutating(true);
      try {
        const res = await apiv3Post(`/attachments/${attachmentId}/reextract`);
        return toReextractSuccessResult(res.data);
      } catch (err) {
        return toReextractErrorResult(err);
      } finally {
        setIsMutating(false);
      }
    },
    [],
  );

  return { trigger, isMutating };
};
