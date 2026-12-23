import { atom } from 'jotai';

import type { AttachmentMatch } from '../interfaces';

export type AttachmentPreviewFocus = {
  readonly pageId: string;
  readonly tab: 'body' | 'attachments';
  readonly pinned: AttachmentMatch | null;
};

export const attachmentPreviewFocusAtom = atom<AttachmentPreviewFocus | null>(
  null,
);
