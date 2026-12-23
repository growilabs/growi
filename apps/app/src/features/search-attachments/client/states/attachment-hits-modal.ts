import { atom } from 'jotai';

import type { IPageWithSearchMeta } from '~/interfaces/search';

import type { AttachmentMatch } from '../interfaces';

export type AttachmentHitsModalState = {
  readonly page: IPageWithSearchMeta;
  readonly pinned: AttachmentMatch | null;
};

export const attachmentHitsModalAtom = atom<AttachmentHitsModalState | null>(
  null,
);
