import type { IPageWithSearchMeta } from '~/interfaces/search';

import type { AttachmentMatch } from '../interfaces';
import { foldAttachmentHits } from './summarize-attachment-hits';

export type AttachmentRow = AttachmentMatch & {
  readonly page: IPageWithSearchMeta;
};

export const toAttachmentRows = (
  pages: readonly IPageWithSearchMeta[],
): AttachmentRow[] =>
  pages.flatMap((page) =>
    foldAttachmentHits(page.meta?.attachmentHits ?? []).map((match) => ({
      ...match,
      page,
    })),
  );
