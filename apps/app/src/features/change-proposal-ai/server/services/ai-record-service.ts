import type { IUserHasId } from '@growi/core';

import type { AiRecordView } from '../../interfaces';

export const getAiRecordForRequester = async (
  proposalId: string,
  viewer: IUserHasId,
): Promise<
  | { readonly ok: true; readonly value: AiRecordView }
  | { readonly ok: false; readonly error: { readonly code: 'not-found' } }
> => {
  throw new Error('not implemented: getAiRecordForRequester');
};

export const markThreadDeleted = async (
  threadId: string,
  deletedAt: Date,
): Promise<void> => {
  throw new Error('not implemented: markThreadDeleted');
};
